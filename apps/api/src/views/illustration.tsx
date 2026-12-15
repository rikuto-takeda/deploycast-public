/**
 * トップのイラスト。元の PNG（1枚 1.2〜1.4MB）は重いので、幅を2段階に縮めた AVIF と WebP を出し分ける。
 * AVIF に対応したブラウザは AVIF、それ以外は WebP を読む。ファイルは public/illustrations/<name>-<幅>.(avif|webp)
 */
export function Illustration(props: {
  name: string;
  /** 用意してある幅（px）。小さい順 */
  widths: readonly [number, number];
  /** 画面上の表示幅（<img sizes>） */
  sizes: string;
  width: number;
  height: number;
}) {
  const base = `/illustrations/${props.name}`;
  const srcset = (ext: string) => props.widths.map((w) => `${base}-${w}.${ext} ${w}w`).join(", ");
  return (
    <picture>
      <source type="image/avif" srcset={srcset("avif")} sizes={props.sizes} />
      <img
        src={`${base}-${props.widths[1]}.webp`}
        srcset={srcset("webp")}
        sizes={props.sizes}
        alt=""
        width={props.width}
        height={props.height}
        loading="lazy"
        decoding="async"
      />
    </picture>
  );
}
