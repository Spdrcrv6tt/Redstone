"use client";

import { memo, useState } from "react";
import { Button, ProgressBar, Tooltip } from "@fluentui/react-components";
import { ArrowClockwiseRegular, ArrowDownloadRegular, CopyRegular, DismissRegular, OpenRegular } from "@fluentui/react-icons";
import { useChat } from "@/lib/chat";
import type { GeneratedImage } from "@/lib/types";

const ASPECT: Record<string, string> = { square: "1 / 1", portrait: "7 / 9", landscape: "9 / 7", wide: "16 / 9", ultrawide: "11 / 4" };

export const ImageCard = memo(function ImageCard({ image, messageId }: { image: GeneratedImage; messageId: string }) {
  const retry = useChat((s) => s.retryImage);
  // Images render inside the reply's turn, so cancelling one stops that turn.
  const cancel = useChat((s) => s.stop);
  const busy = useChat((s) => !!s.live);
  const [showPrompt, setShowPrompt] = useState(false);
  const p = image.progress;
  const pct = p && p.total ? p.step / p.total : undefined;
  const ratio = image.width && image.height ? `${image.width} / ${image.height}` : ASPECT[image.spec.aspect];

  return (
    <figure className="gen-image">
      <div className="gen-frame" style={{ aspectRatio: ratio }}>
        {image.status === "done" && image.url ? (
          <a href={image.url} target="_blank" rel="noreferrer">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={image.url} alt={image.spec.prompt} />
          </a>
        ) : (
          <div className="gen-pending">
            {image.status === "error" ? (
              <>
                <p className="gen-error">{image.error ?? "The image couldn't be generated."}</p>
                <Button icon={<ArrowClockwiseRegular />} disabled={busy} onClick={() => retry(messageId, image.id)}>
                  Try again
                </Button>
              </>
            ) : (
              <>
                <p className="gen-phase">
                  {p?.phase === "Rendering" && p.total ? `Rendering, step ${p.step} of ${p.total}` : (p?.phase ?? "Queued")}
                </p>
                <ProgressBar value={pct} thickness="medium" className="gen-progress" />
                <Button size="small" appearance="subtle" icon={<DismissRegular />} onClick={cancel}>
                  Cancel
                </Button>
              </>
            )}
          </div>
        )}
      </div>
      <figcaption className="gen-caption">
        <span>
          Z-Image {image.spec.quality === "photo" ? "base" : "turbo"}
          {image.width ? `, ${image.width}x${image.height}` : ""}
          {image.seconds ? `, ${image.seconds} s` : ""}
          {image.seed !== undefined ? `, seed ${image.seed}` : ""}
        </span>
        <span className="code-spacer" />
        <Button size="small" appearance="subtle" onClick={() => setShowPrompt(!showPrompt)}>
          {showPrompt ? "Hide prompt" : "Prompt"}
        </Button>
        <Tooltip content="Copy prompt" relationship="label">
          <Button size="small" appearance="subtle" icon={<CopyRegular />} onClick={() => void navigator.clipboard.writeText(image.spec.prompt)} />
        </Tooltip>
        {image.url && (
          <>
            <Tooltip content="Open full size" relationship="label">
              <Button as="a" href={image.url} target="_blank" size="small" appearance="subtle" icon={<OpenRegular />} />
            </Tooltip>
            <Tooltip content="Download" relationship="label">
              <Button as="a" href={image.url} download size="small" appearance="subtle" icon={<ArrowDownloadRegular />} />
            </Tooltip>
          </>
        )}
      </figcaption>
      {showPrompt && <p className="gen-prompt">{image.spec.prompt}</p>}
    </figure>
  );
});
