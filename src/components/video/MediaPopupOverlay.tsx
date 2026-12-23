import React from "react";
import {
  AbsoluteFill,
  Img,
  OffthreadVideo,
  Sequence,
  interpolate,
  spring,
  staticFile,
  useCurrentFrame,
  useVideoConfig,
} from "remotion";
import type { MediaPopupCue } from "../../types/aiEdit";
import type { AspectRatio } from "../../types/scene";

const resolveAssetSrc = (src: string): string => {
  if (
    src.startsWith("http://") ||
    src.startsWith("https://") ||
    src.startsWith("blob:") ||
    src.startsWith("data:")
  ) {
    return src;
  }
  return staticFile(src);
};

interface SingleMediaPopupProps {
  popup: MediaPopupCue;
  durationInFrames: number;
  aspectRatio: AspectRatio;
}

const SingleMediaPopup: React.FC<SingleMediaPopupProps> = ({
  popup,
  durationInFrames,
  aspectRatio,
}) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  const isPortrait = aspectRatio === "9:16";
  const isSquare = aspectRatio === "1:1";

  const enterSpring = spring({
    frame,
    fps,
    config: {
      damping: 14,
      stiffness: 140,
      mass: 0.7,
    },
  });

  const exitFrames = Math.min(12, Math.floor(durationInFrames / 4));
  const exitProgress = interpolate(
    frame,
    [Math.max(0, durationInFrames - exitFrames), durationInFrames],
    [1, 0],
    {
      extrapolateLeft: "clamp",
      extrapolateRight: "clamp",
    }
  );

  const combined = Math.min(enterSpring, exitProgress);
  const opacity = interpolate(combined, [0, 1], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });

  let animTransform = "";
  if (popup.animation === "slide-left") {
    const tx = interpolate(combined, [0, 1], [60, 0], {
      extrapolateLeft: "clamp",
      extrapolateRight: "clamp",
    });
    animTransform = `translateX(${tx}px)`;
  } else if (popup.animation === "slide-up") {
    const ty = interpolate(combined, [0, 1], [60, 0], {
      extrapolateLeft: "clamp",
      extrapolateRight: "clamp",
    });
    animTransform = `translateY(${ty}px)`;
  } else if (popup.animation === "zoom") {
    const sc = interpolate(combined, [0, 1], [0.78, 1], {
      extrapolateLeft: "clamp",
      extrapolateRight: "clamp",
    });
    animTransform = `scale(${sc})`;
  } else {
    const sc = interpolate(combined, [0, 1], [0.88, 1], {
      extrapolateLeft: "clamp",
      extrapolateRight: "clamp",
    });
    const ty = interpolate(combined, [0, 1], [20, 0], {
      extrapolateLeft: "clamp",
      extrapolateRight: "clamp",
    });
    animTransform = `translateY(${ty}px) scale(${sc})`;
  }

  const resolvedSrc = resolveAssetSrc(popup.src);

  const isSvgAsset =
    resolvedSrc.startsWith("data:image/svg+xml") ||
    /\.svg(\?|$)/i.test(resolvedSrc);

  const mediaElement =
    popup.kind === "video" ? (
      <OffthreadVideo
        src={resolvedSrc}
        muted={popup.muted ?? true}
        style={{
          width: "100%",
          height: "100%",
          objectFit: "cover",
        }}
      />
    ) : isSvgAsset ? (
      // Plain <img> avoids Remotion's delayRender hang if an AI-generated SVG has malformed XML
      // eslint-disable-next-line @remotion/warn-native-media-tag
      <img
        src={resolvedSrc}
        alt={popup.caption || popup.fileName || "Overlay"}
        onError={(e) => {
          e.currentTarget.style.display = "none";
        }}
        style={{
          width: "100%",
          height: "100%",
          objectFit: "cover",
        }}
      />
    ) : (
      <Img
        src={resolvedSrc}
        maxRetries={1}
        style={{
          width: "100%",
          height: "100%",
          objectFit: "cover",
        }}
      />
    );

  // Fullscreen B-roll cutaway
  if (popup.layout === "fullscreen-broll") {
    return (
      <AbsoluteFill
        style={{
          opacity,
          backgroundColor: "#050814",
        }}
      >
        <div
          style={{
            width: "100%",
            height: "100%",
            transform: animTransform,
          }}
        >
          {mediaElement}
        </div>
        {popup.caption && (
          <div
            style={{
              position: "absolute",
              bottom: isPortrait ? 120 : 48,
              left: isPortrait ? 40 : 60,
              padding: "10px 20px",
              borderRadius: 12,
              backgroundColor: "rgba(15, 23, 42, 0.84)",
              border: "1px solid rgba(96, 165, 250, 0.45)",
              color: "#f8fafc",
              fontFamily: "Inter, system-ui, sans-serif",
              fontSize: isPortrait ? 24 : 22,
              fontWeight: 600,
              boxShadow: "0 12px 30px rgba(0,0,0,0.5)",
            }}
          >
            {popup.caption}
          </div>
        )}
      </AbsoluteFill>
    );
  }

  // Center Spotlight showcase
  if (popup.layout === "center-spotlight") {
    const cardWidth = isPortrait ? 900 : isSquare ? 820 : 1080;
    const cardHeight = isPortrait ? 560 : isSquare ? 520 : 620;

    return (
      <AbsoluteFill
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          backgroundColor: `rgba(6, 10, 22, ${0.58 * opacity})`,
          opacity,
        }}
      >
        <div
          style={{
            width: cardWidth,
            height: cardHeight,
            borderRadius: 24,
            overflow: "hidden",
            border: "2px solid rgba(96, 165, 250, 0.55)",
            backgroundColor: "#0f172a",
            boxShadow:
              "0 30px 80px rgba(0, 0, 0, 0.78), 0 0 40px rgba(59, 130, 246, 0.25)",
            transform: animTransform,
            position: "relative",
          }}
        >
          {mediaElement}
          {popup.caption && (
            <div
              style={{
                position: "absolute",
                bottom: 0,
                left: 0,
                right: 0,
                padding: "20px 28px",
                background:
                  "linear-gradient(to top, rgba(8, 13, 26, 0.92), rgba(8, 13, 26, 0))",
                color: "#ffffff",
                fontFamily: "Inter, system-ui, sans-serif",
                fontSize: isPortrait ? 28 : 26,
                fontWeight: 700,
              }}
            >
              {popup.caption}
            </div>
          )}
        </div>
      </AbsoluteFill>
    );
  }

  // Floating picture-in-picture card (top-right, bottom-right, or left)
  const cardW = isPortrait ? 520 : isSquare ? 460 : 580;
  const cardH = isPortrait ? 320 : isSquare ? 300 : 350;

  const positionStyle: React.CSSProperties =
    popup.layout === "card-bottom-right"
      ? { bottom: isPortrait ? 140 : 56, right: isPortrait ? 48 : 56 }
      : popup.layout === "card-left"
      ? { top: isPortrait ? 160 : 96, left: isPortrait ? 48 : 56 }
      : { top: isPortrait ? 160 : 56, right: isPortrait ? 48 : 56 };

  return (
    <div
      style={{
        position: "absolute",
        ...positionStyle,
        width: cardW,
        height: cardH,
        borderRadius: 20,
        overflow: "hidden",
        border: "2px solid rgba(96, 165, 250, 0.55)",
        backgroundColor: "#0f172a",
        boxShadow:
          "0 24px 60px rgba(0, 0, 0, 0.75), 0 0 30px rgba(59, 130, 246, 0.22)",
        opacity,
        transform: animTransform,
        pointerEvents: "none",
      }}
    >
      {mediaElement}
      {popup.caption && (
        <div
          style={{
            position: "absolute",
            bottom: 0,
            left: 0,
            right: 0,
            padding: "14px 18px",
            background:
              "linear-gradient(to top, rgba(8, 13, 26, 0.92), rgba(8, 13, 26, 0))",
            color: "#f8fafc",
            fontFamily: "Inter, system-ui, sans-serif",
            fontSize: 20,
            fontWeight: 600,
          }}
        >
          {popup.caption}
        </div>
      )}
    </div>
  );
};

export interface MediaPopupOverlayProps {
  popups?: MediaPopupCue[];
  aspectRatio?: AspectRatio;
}

/**
 * Renders animated image and video pop-ups scheduled across the timeline.
 */
export const MediaPopupOverlay: React.FC<MediaPopupOverlayProps> = ({
  popups = [],
  aspectRatio = "16:9",
}) => {
  const { fps, durationInFrames } = useVideoConfig();

  const activePopups = popups.filter(
    (p) => p && p.enabled !== false && Boolean(p.src)
  );

  if (activePopups.length === 0) return null;

  return (
    <AbsoluteFill style={{ pointerEvents: "none" }}>
      {activePopups.map((popup, index) => {
        const startFrame = Math.max(
          0,
          Math.min(Math.round(popup.atSeconds * fps), Math.max(0, durationInFrames - 15))
        );
        const requestedFrames = Math.max(
          15,
          Math.round((popup.durationSeconds || 4) * fps)
        );
        const safeDuration = Math.min(
          requestedFrames,
          Math.max(15, durationInFrames - startFrame)
        );

        return (
          <Sequence
            key={popup.id || `popup-${index}`}
            from={startFrame}
            durationInFrames={safeDuration}
            name={`MediaPopup-${popup.fileName || index}`}
          >
            <SingleMediaPopup
              popup={popup}
              durationInFrames={safeDuration}
              aspectRatio={aspectRatio}
            />
          </Sequence>
        );
      })}
    </AbsoluteFill>
  );
};
