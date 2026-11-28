import { useEffect, useState } from 'react';
import { defaultCover } from '../cover';

export function CoverImage({
  url,
  name,
  size = 44,
}: {
  url: string | null;
  name: string;
  size?: number;
}) {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [url]);
  const style = { width: size, height: size, fontSize: Math.max(11, size * 0.34) };
  if (url && !failed) {
    return <img className="cover" style={style} src={url} alt="" onError={() => setFailed(true)} />;
  }
  const d = defaultCover(name);
  return (
    <span className="cover cover-default" style={{ ...style, background: d.background }} aria-hidden="true">
      {d.initials}
    </span>
  );
}
