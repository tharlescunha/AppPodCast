export function ProgressBar({ percent }: { percent: number }) {
  return (
    <div
      className="progress"
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={percent}
      aria-label="Progresso do episódio"
    >
      <span style={{ width: `${percent}%` }} />
    </div>
  );
}
