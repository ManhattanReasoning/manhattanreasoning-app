import type { Usage } from "../api";
import { formatMonth } from "../format";

/** Build-minutes used against the monthly quota. */
export function UsageMeter({
  used,
  limit,
  remaining,
  month,
}: {
  used: number;
  limit: number;
  remaining: number;
  month?: string;
}) {
  const fraction = limit > 0 ? Math.min(1, used / limit) : 0;
  const tone = remaining <= 0 ? "bad" : remaining < limit * 0.1 ? "warn" : "ok";
  return (
    <div className="meter">
      <div className="meter-head">
        <span className="meter-figure">
          <strong>{used.toLocaleString()}</strong> of {limit.toLocaleString()} build-minutes
        </span>
        <span className={`meter-left meter-${tone}`}>
          {remaining.toLocaleString()} left
        </span>
      </div>
      <div
        className="meter-track"
        role="meter"
        aria-label="Build-minutes used this month"
        aria-valuemin={0}
        aria-valuemax={limit}
        aria-valuenow={Math.min(used, limit)}
        aria-valuetext={`${used} of ${limit} build-minutes used`}
      >
        <div className={`meter-fill meter-fill-${tone}`} style={{ width: `${fraction * 100}%` }} />
      </div>
      <p className="meter-note">
        {month ? `${formatMonth(month)}. ` : ""}Resets at the start of each month (UTC). Failed
        and cancelled builds count too.
      </p>
    </div>
  );
}

function duration(seconds: number) {
  const mins = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return rest ? `${mins}m ${rest}s` : `${mins}m`;
}

export function PlanUsage({ usage }: { usage: Usage }) {
  const { board_seconds_used: used, board_seconds_limit: limit,
    board_seconds_remaining: left } = usage;
  return (
    <>
      {used != null && limit != null && limit > 0 && left != null ? (
        <div className="meter">
          <div className="meter-head">
            <span className="meter-figure">
              <strong>{duration(used)}</strong> of {duration(limit)} board time
            </span>
            <span className={`meter-left meter-${left === 0 ? "bad" : left < 60 ? "warn" : "ok"}`}>
              {duration(left)} left
            </span>
          </div>
          <div className="meter-track" role="meter" aria-label="Board time used this month"
            aria-valuemin={0} aria-valuemax={limit} aria-valuenow={Math.min(used, limit)}
            aria-valuetext={`${duration(used)} of ${duration(limit)} board time used`}>
            <div className="meter-fill meter-fill-ok"
              style={{ width: `${Math.min(100, 100 * used / limit)}%` }} />
          </div>
          <p className="meter-note">Release your board when done. Idle time counts too.</p>
        </div>
      ) : null}
      <UsageMeter used={Math.min(usage.build_minutes_used, usage.build_minutes_limit)} limit={usage.build_minutes_limit}
        remaining={Math.max(0, usage.build_minutes_limit - usage.build_minutes_used)} month={usage.month} />
      {((usage.purchased_build_minutes ?? 0) > 0 || Object.keys(usage.build_packs ?? {}).length > 0) && (
        <p><strong>{(usage.purchased_build_minutes ?? 0).toLocaleString()}</strong> purchased minutes left · {usage.build_minutes_remaining.toLocaleString()} total available</p>
      )}
      {usage.build_minute_expirations?.map(({ minutes, expires_at }, index) => {
        const expiry = new Date(expires_at * 1000);
        const days = Math.ceil((expiry.getTime() - Date.now()) / 86400000);
        const tone = days <= 7 ? "bad" : days <= 30 ? "warn" : "ok";
        return (
          <p key={index} className={`meter-note meter-${tone}`}>
            {days <= 7 ? "Expires within a week · " : days <= 30 ? "Expires within 30 days · " : ""}
            {minutes.toLocaleString()} min · Expires <time dateTime={expiry.toISOString()}>
              {expiry.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}
            </time>
          </p>
        );
      })}
    </>
  );
}
