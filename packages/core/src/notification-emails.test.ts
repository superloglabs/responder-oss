import { describe, expect, it } from "vitest";
import {
  alertFiringEmail,
  alertRecoveredEmail,
  checkFailingEmail,
  errorIssueEmail,
  renderNotificationEmail,
} from "./notification-emails.js";
import { notificationEmailUnsubscribeToken, verifyNotificationEmailUnsubscribeToken } from "./notification-email-unsubscribe.js";

const rule = {
  aggregation: "count" as const,
  comparator: "gt" as const,
  field: null,
  filter: { service: "checkout", severity: "error" as const },
  metricName: null,
  source: "logs" as const,
  threshold: 10,
  windowMinutes: 5,
};

const footer = {
  settingsUrl: "https://superlog.sh/settings/workspace",
  unsubscribeUrl: "https://superlog.sh/api/email-notifications/unsubscribe?token=t",
  workspaceName: "Acme",
};

describe("notification email content", () => {
  it("says what fired, the value, and links to the alert", () => {
    const content = alertFiringEmail({
      alertDescription: "Check the payment provider first.",
      alertName: "Checkout errors",
      alertUrl: "https://superlog.sh/alerts/alert-1",
      groupBy: "service.name",
      groupKey: "checkout",
      rule,
      value: 25,
    });

    expect(content).toEqual({
      details: [],
      heading: "Checkout errors is firing for service.name checkout",
      link: { label: "View alert", url: "https://superlog.sh/alerts/alert-1" },
      paragraphs: [
        "ERROR logs from checkout in the last 5 minutes: 25, above 10.",
        "Check the payment provider first.",
      ],
      subject: "Alert firing: Checkout errors for service.name checkout",
    });
  });

  it("says how long an alert fired before it recovered", () => {
    const content = alertRecoveredEmail({
      alertName: "Checkout errors", alertUrl: null, firingForMs: 90 * 60_000, groupBy: null, groupKey: "", rule, value: 3,
    });

    expect(content.subject).toBe("Alert recovered: Checkout errors");
    expect(content.paragraphs).toEqual(["It recovered after 1 hour 30 minutes. The value is 3, at or below 10."]);
    expect(content.link).toBeNull();
  });

  it("keeps subjects on one line", () => {
    const check = checkFailingEmail({
      checkName: "Shop\nhealth", checkUrl: null, failures: 2, location: "eu-west-3", method: "GET",
      reason: "Status 503", url: "https://shop.example.com/health",
    });
    const error = errorIssueEmail({
      exceptionType: "TypeError", seenAt: "2026-12-10T12:00:00.000Z", service: null,
      title: "TypeError: x is undefined\n  at handler", transition: "regressed",
    }, "https://superlog.sh/errors/issue-1");

    expect(check.subject).toBe("Check failing: Shop health");
    expect(check.paragraphs).toEqual(["The last 2 runs failed from eu-west-3: Status 503"]);
    expect(error.subject).toBe("Error returned: TypeError: x is undefined at handler");
    expect(error.details).toContainEqual({ label: "Service", value: "unknown" });
  });
});

describe("long names", () => {
  it("cuts at a whole character, not inside an emoji", () => {
    const content = checkFailingEmail({
      checkName: "😀".repeat(200), checkUrl: null, failures: 1, location: "local", method: "GET", reason: "Timeout", url: "https://shop.example.com",
    });

    expect(content.heading).toBe(`${"😀".repeat(149)}… is failing`);
    expect(content.heading.isWellFormed()).toBe(true);
  });
});

describe("renderNotificationEmail", () => {
  it("escapes text from telemetry in the HTML", () => {
    const content = errorIssueEmail({
      exceptionType: "Error", seenAt: "2026-12-10T12:00:00.000Z", service: "<api>",
      title: "<script>alert(1)</script>", transition: "new",
    }, "https://superlog.sh/errors/issue-1?a=1&b=2");

    const rendered = renderNotificationEmail(content, footer);

    expect(rendered.html).not.toContain("<script>");
    expect(rendered.html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(rendered.html).toContain("&lt;api&gt;");
    expect(rendered.html).toContain("https://superlog.sh/errors/issue-1?a=1&amp;b=2");
    expect(rendered.text).toContain("View error: https://superlog.sh/errors/issue-1?a=1&b=2");
    expect(rendered.subject).toBe("New error: <script>alert(1)</script>");
  });

  it("leaves out footer links it doesn't have", () => {
    const rendered = renderNotificationEmail(checkFailingEmail({
      checkName: "Shop health", checkUrl: null, failures: 1, location: "local", method: "GET", reason: "Timeout", url: "https://shop.example.com",
    }), { settingsUrl: null, unsubscribeUrl: null, workspaceName: "Acme" });

    expect(rendered.text).not.toContain("Stop these emails");
    expect(rendered.html).not.toContain("Stop these emails");
  });
});

describe("unsubscribe tokens", () => {
  const key = Buffer.alloc(32, 7).toString("base64");
  const member = { organizationId: "00000000-0000-4000-8000-000000000001", userId: "00000000-0000-4000-8000-000000000002" };

  it("verifies a token it made", () => {
    expect(verifyNotificationEmailUnsubscribeToken(notificationEmailUnsubscribeToken(member, key), key)).toEqual(member);
  });

  it("refuses to sign or verify with a key that isn't 32 bytes", () => {
    const short = Buffer.alloc(4, 1).toString("base64");
    expect(() => notificationEmailUnsubscribeToken(member, short)).toThrow("32-byte");
    expect(() => verifyNotificationEmailUnsubscribeToken(notificationEmailUnsubscribeToken(member, key), short)).toThrow("32-byte");
  });

  it("refuses a token for another member or signed with another key", () => {
    const token = notificationEmailUnsubscribeToken(member, key);
    const [, , signature] = token.split(".");
    expect(verifyNotificationEmailUnsubscribeToken(`${member.organizationId}.00000000-0000-4000-8000-000000000003.${signature}`, key)).toBeNull();
    expect(verifyNotificationEmailUnsubscribeToken(token, Buffer.alloc(32, 8).toString("base64"))).toBeNull();
    expect(verifyNotificationEmailUnsubscribeToken("not-a-token", key)).toBeNull();
    expect(verifyNotificationEmailUnsubscribeToken(`${token}.extra`, key)).toBeNull();
  });
});
