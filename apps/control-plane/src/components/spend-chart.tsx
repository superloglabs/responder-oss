import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import type { TelemetrySpendSummary } from "../workspace-home-api";
import { formatDollars, spendChart } from "../workspace-home-presentation";

const WIDTH = 680;
const HEIGHT = 200;

function axisDays(month: string, daysInMonth: number): string[] {
  const name = new Date(`${month}-01T00:00:00Z`).toLocaleString("en-US", { month: "short", timeZone: "UTC" }).toUpperCase();
  return [1, 10, 20, daysInMonth].map((day) => `${name} ${day}`);
}

// The month's cumulative spend and, for the current month, the forecast to
// its end.
export function SpendChart({ label: name = "Usage", summary }: { label?: string; summary: TelemetrySpendSummary }) {
  const chart = spendChart(summary, WIDTH, HEIGHT);
  const label = `Spend in ${summary.month}: ${formatDollars(summary.totalCost)} so far${summary.forecast === null ? "" : `, forecast ${formatDollars(summary.forecast)}`}`;
  return (
    <figure className="spendChart" aria-label={label}>
      <div className="spendChart__body">
        <div aria-hidden="true" className="spendChart__ticks">
          {chart.labels.map((tick, index) => <span key={index}>{tick}</span>)}
        </div>
        <svg aria-hidden="true" className="spendChart__plot" preserveAspectRatio="none" viewBox={`0 -4 ${WIDTH} ${HEIGHT + 8}`}>
          {[0, 1, 2, 3].map((step) => (
            <line className={step === 3 ? "spendChart__base" : "spendChart__grid"} key={step} vectorEffect="non-scaling-stroke" x1="0" x2={WIDTH} y1={(HEIGHT / 3) * step} y2={(HEIGHT / 3) * step} />
          ))}
          {chart.todayX !== null ? <line className="spendChart__today" vectorEffect="non-scaling-stroke" x1={chart.todayX} x2={chart.todayX} y1="0" y2={HEIGHT} /> : null}
          {chart.area ? <path className="spendChart__area" d={chart.area} /> : null}
          {chart.usageLine ? <path className="spendChart__usage" d={chart.usageLine} vectorEffect="non-scaling-stroke" /> : null}
          {chart.forecastLine ? <path className="spendChart__forecast" d={chart.forecastLine} vectorEffect="non-scaling-stroke" /> : null}
        </svg>
      </div>
      <div aria-hidden="true" className="spendChart__axis">
        {axisDays(summary.month, summary.daysInMonth).map((day) => <span key={day}>{day}</span>)}
      </div>
      <figcaption className="spendChart__legend">
        <span><i className="spendChart__swatch spendChart__swatch--usage" />{name}</span>
        {summary.forecast !== null ? <span><i className="spendChart__swatch spendChart__swatch--forecast" />Forecast {formatDollars(summary.forecast)}</span> : null}
      </figcaption>
    </figure>
  );
}

export function DetailsLink({ children = "Details", to }: { children?: ReactNode; to: string }) {
  return (
    <Link className="homeButton" to={to}>
      {children}
      <svg aria-hidden="true" fill="none" height="11" viewBox="0 0 12 12" width="11"><path d="M4.5 2.5 8 6l-3.5 3.5" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.3" /></svg>
    </Link>
  );
}

export function Chevron() {
  return (
    <svg aria-hidden="true" className="homeCard__chevron" fill="none" height="12" viewBox="0 0 12 12" width="12"><path d="M4.5 2.5 8 6l-3.5 3.5" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.3" /></svg>
  );
}

// A card that links to its page; its heading and subheading sit at the top.
export function HomeCard({ children, subtitle, title, to }: { children: ReactNode; subtitle: ReactNode; title: string; to: string }) {
  return (
    <Link className="homeCard" to={to}>
      <div className="homeCard__head">
        <div>
          <h2>{title}</h2>
          <p>{subtitle}</p>
        </div>
        <Chevron />
      </div>
      {children}
    </Link>
  );
}

export function HomeRows({ rows }: { rows: Array<{ label: string; value: ReactNode }> }) {
  return (
    <dl className="homeRows">
      {rows.map((row) => (
        <div key={row.label}><dt>{row.label}</dt><dd>{row.value}</dd></div>
      ))}
    </dl>
  );
}
