import {
  IconAdjustmentsHorizontalFilled,
  IconAdjustmentsHorizontal,
  IconBan,
  IconChecklist,
  IconFlag,
  IconChartBar,
  IconBellFilled,
  IconBookmarkFilled,
  IconBoltFilled,
  IconBookFilled,
  IconBugFilled,
  IconChartAreaLineFilled,
  IconCompassFilled,
  IconFileDiffFilled,
  IconFileTextFilled,
  IconHomeFilled,
  IconLayoutDashboardFilled,
  IconLayoutGrid,
  IconPuzzleFilled,
  IconSitemapFilled,
  IconTagFilled,
  IconUsers,
  IconWorldFilled,
} from "@tabler/icons-react";
import {
  CoinsIcon,
  FlagIcon,
  GearIcon,
  LightningIcon,
  ListBulletsIcon,
  ScanIcon,
} from "@phosphor-icons/react";
import type { NavigationSection } from "../primary-navigation";
import { FirewallIcon } from "./firewall-icon";

const navigationIcons: Record<NavigationSection, typeof GearIcon | typeof IconBoltFilled> = {
  "signal-setup": IconChecklist,
  "signal-findings": IconFlag,
  "signal-firewall": FirewallIcon,
  "signal-usage": IconChartBar,
  agents: LightningIcon,
  "ai-models": CoinsIcon,
  alerts: IconBellFilled,
  automations: IconBoltFilled,
  dashboards: IconLayoutDashboardFilled,
  errors: IconBugFilled,
  home: IconHomeFilled,
  integrations: IconPuzzleFilled,
  issues: ListBulletsIcon,
  logs: IconFileTextFilled,
  memory: IconBookmarkFilled,
  metrics: IconChartAreaLineFilled,
  "pull-requests": IconFileDiffFilled,
  scans: ScanIcon,
  settings: IconAdjustmentsHorizontalFilled,
  "shield-overview": IconLayoutGrid,
  "shield-users": IconUsers,
  "shield-blocklist": IconBan,
  "shield-setup": IconChecklist,
  skills: IconBookFilled,
  suggestions: FlagIcon,
  synthetics: IconWorldFilled,
  "tag-mode": IconTagFilled,
  "telemetry-overview": IconCompassFilled,
  "telemetry-setup": IconChecklist,
  traces: IconSitemapFilled,
};

export function NavigationIcon({ section, signal = false }: { section: NavigationSection; signal?: boolean }) {
  const Icon = signal && section === "settings" ? IconAdjustmentsHorizontal : navigationIcons[section];
  return <Icon size={16} aria-hidden="true" />;
}
