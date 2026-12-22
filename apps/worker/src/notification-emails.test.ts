import { afterEach, describe, expect, it, vi } from "vitest";
import type { NotificationEmail } from "@responder/core/db/notification-emails";
import {
  deliverNotificationEmail,
  notificationEmailsPerHour,
  type NotificationEmailDependencies,
} from "./notification-emails.js";

const now = new Date("2026-12-10T12:00:00.000Z");

function email(overrides: Partial<NotificationEmail> = {}): NotificationEmail {
  return {
    attempts: 1,
    category: "alerts",
    content: {
      details: [],
      heading: "Checkout errors is firing",
      link: { label: "View alert", url: "https://superlog.sh/alerts/alert-1" },
      paragraphs: ["Error logs in the last 5 minutes: 25, above 10."],
      subject: "Alert firing: Checkout errors",
    },
    createdAt: now,
    eventKey: "telemetry-alert-episode:episode-1:firing",
    id: "email-1",
    nextAttemptAt: now,
    opensThread: true,
    organizationId: "org-1",
    recipients: null,
    sentAt: null,
    status: "sending",
    threadKey: "telemetry-alert-episode:episode-1",
    ...overrides,
  };
}

function dependencies(overrides: Partial<NotificationEmailDependencies> = {}): NotificationEmailDependencies {
  return {
    gapMs: 0,
    now: () => now,
    organizationName: vi.fn(async () => "Acme"),
    origin: "https://superlog.sh",
    paused: vi.fn(async () => false),
    recipients: vi.fn(async () => [
      { email: "ana@example.com", userId: "user-1" },
      { email: "bo@example.com", userId: "user-2" },
    ]),
    reserve: vi.fn(async () => true),
    send: vi.fn(async () => true),
    settings: vi.fn(async () => ({ alerts: true, errorIssues: true })),
    threadStatus: vi.fn(async () => "sent" as const),
    unsubscribeUrl: vi.fn((origin: string, input: { userId: string }) => `${origin}/api/email-notifications/unsubscribe?token=${input.userId}`),
    ...overrides,
  };
}

describe("deliverNotificationEmail", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("sends each member their own copy with a one-click unsubscribe link", async () => {
    vi.spyOn(console, "info").mockImplementation(() => undefined);
    const deps = dependencies();

    expect(await deliverNotificationEmail(email(), deps)).toEqual({ recipients: 2, status: "sent" });

    expect(deps.send).toHaveBeenCalledTimes(2);
    const first = vi.mocked(deps.send).mock.calls[0]![0];
    expect(first).toEqual(expect.objectContaining({
      headers: {
        "List-Unsubscribe": "<https://superlog.sh/api/email-notifications/unsubscribe?token=user-1>",
        "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
      },
      idempotencyKey: "notification-email/email-1/user-1",
      subject: "Alert firing: Checkout errors",
      to: "ana@example.com",
    }));
    expect(first.text).toContain("You get this email because you are a member of Acme on Superlog.");
    expect(first.text).toContain("Stop these emails: https://superlog.sh/api/email-notifications/unsubscribe?token=user-1");
    expect(first.html).toContain("https://superlog.sh/settings/workspace");
    expect(vi.mocked(deps.send).mock.calls[1]![0]).toEqual(expect.objectContaining({
      idempotencyKey: "notification-email/email-1/user-2",
      to: "bo@example.com",
    }));
  });

  it("drops an email whose kind the workspace turned off", async () => {
    const deps = dependencies({ settings: vi.fn(async () => ({ alerts: false, errorIssues: true })) });

    expect(await deliverNotificationEmail(email(), deps)).toEqual({ status: "cancelled" });
    expect(deps.send).not.toHaveBeenCalled();
  });

  it("skips opening emails past the hourly limit", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const deps = dependencies({ reserve: vi.fn(async () => false) });

    expect(await deliverNotificationEmail(email(), deps)).toEqual({ status: "skipped" });
    expect(deps.reserve).toHaveBeenCalledWith(expect.objectContaining({ id: "email-1" }), notificationEmailsPerHour, now);
    expect(deps.send).not.toHaveBeenCalled();
  });

  it("sends a recovery without counting it against the limit once its firing email was sent", async () => {
    vi.spyOn(console, "info").mockImplementation(() => undefined);
    const deps = dependencies({ reserve: vi.fn(async () => false) });
    const recovery = email({ eventKey: "telemetry-alert-episode:episode-1:recovered", id: "email-2", opensThread: false });

    expect(await deliverNotificationEmail(recovery, deps)).toEqual({ recipients: 2, status: "sent" });
    expect(deps.threadStatus).toHaveBeenCalledWith("org-1", "telemetry-alert-episode:episode-1");
    expect(deps.reserve).not.toHaveBeenCalled();
  });

  it("drops queued emails while the workspace's notifications are paused", async () => {
    const deps = dependencies({ paused: vi.fn(async () => true) });

    expect(await deliverNotificationEmail(email(), deps)).toEqual({ status: "cancelled" });
    expect(await deliverNotificationEmail(email({ opensThread: false }), deps)).toEqual({ status: "cancelled" });
    expect(deps.send).not.toHaveBeenCalled();
  });

  it("records nothing as sent when email isn't configured", async () => {
    const deps = dependencies({ send: vi.fn(async () => false) });

    expect(await deliverNotificationEmail(email(), deps)).toEqual({ status: "cancelled" });
  });

  it("leaves out links when the app origin isn't a URL", async () => {
    vi.spyOn(console, "info").mockImplementation(() => undefined);
    const deps = dependencies({ origin: "not a url" });

    expect(await deliverNotificationEmail(email(), deps)).toEqual({ recipients: 2, status: "sent" });
    expect(deps.unsubscribeUrl).not.toHaveBeenCalled();
    expect(vi.mocked(deps.send).mock.calls[0]![0].headers).toBeUndefined();
  });

  it("holds a recovery until its firing email is sent, and drops it if that never will be", async () => {
    const recovery = email({ opensThread: false });

    expect(await deliverNotificationEmail(recovery, dependencies({ threadStatus: vi.fn(async () => "pending" as const) })))
      .toEqual({ status: "wait" });
    for (const status of ["skipped", "failed", "cancelled", null] as const) {
      const deps = dependencies({ threadStatus: vi.fn(async () => status) });
      expect(await deliverNotificationEmail(recovery, deps)).toEqual({ status: "cancelled" });
      expect(deps.send).not.toHaveBeenCalled();
    }
  });

  it("lets a failed send throw so the email is retried with the same keys", async () => {
    vi.spyOn(console, "info").mockImplementation(() => undefined);
    let failing = true;
    const deps = dependencies({
      send: vi.fn(async (message) => {
        if (failing && message.to === "bo@example.com") throw new Error("Resend could not send the email: rate limited");
        return true;
      }),
    });

    await expect(deliverNotificationEmail(email(), deps)).rejects.toThrow("rate limited");
    failing = false;
    expect(await deliverNotificationEmail(email({ attempts: 2 }), deps)).toEqual({ recipients: 2, status: "sent" });

    // The retry sends each member's copy with the key it had before, so
    // Resend doesn't deliver the first member's copy twice.
    expect(vi.mocked(deps.send).mock.calls.map(([message]) => message.idempotencyKey)).toEqual([
      "notification-email/email-1/user-1",
      "notification-email/email-1/user-2",
      "notification-email/email-1/user-1",
      "notification-email/email-1/user-2",
    ]);
  });

  it("still sends to the other members when one member's copy fails", async () => {
    const deps = dependencies({
      send: vi.fn(async (message) => {
        if (message.to === "ana@example.com") throw new Error("Resend could not send the email: invalid address");
        return true;
      }),
    });

    await expect(deliverNotificationEmail(email(), deps)).rejects.toThrow("1 of 2 copies failed: Resend could not send the email: invalid address");
    expect(vi.mocked(deps.send).mock.calls.map(([message]) => message.to)).toEqual(["ana@example.com", "bo@example.com"]);
  });

  it("does nothing for a workspace with no one to email", async () => {
    const deps = dependencies({ recipients: vi.fn(async () => []) });

    expect(await deliverNotificationEmail(email(), deps)).toEqual({ status: "cancelled" });
    expect(deps.send).not.toHaveBeenCalled();
  });
});
