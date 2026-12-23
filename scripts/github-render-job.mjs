import fs from "node:fs";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { S3Client, GetObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";

const action = process.argv[2]; // "prepare" | "complete" | "fail"

const region = process.env.REMOTION_AWS_REGION || process.env.AWS_REGION || "af-south-1";
const bucket = process.env.REMOTION_BUCKET_NAME || "";
const accessKeyId = process.env.REMOTION_AWS_ACCESS_KEY_ID || process.env.AWS_ACCESS_KEY_ID || "";
const secretAccessKey =
  process.env.REMOTION_AWS_SECRET_ACCESS_KEY || process.env.AWS_SECRET_ACCESS_KEY || "";

const jobId = process.env.JOB_ID || "";
const propsS3Key = process.env.PROPS_S3_KEY || "";
const outputFileName = process.env.OUTPUT_FILE_NAME || "syntax-ops-final.mp4";
const localOutputPath = process.env.LOCAL_OUTPUT_PATH || "";
const runUrl = process.env.GITHUB_RUN_URL || "";

if (!bucket || !accessKeyId || !secretAccessKey || !jobId) {
  console.error("Missing required env vars: REMOTION_BUCKET_NAME, AWS credentials, JOB_ID.");
  process.exit(1);
}

const s3 = new S3Client({
  region,
  credentials: { accessKeyId, secretAccessKey },
});

const statusKey = `renders/jobs/${jobId}/status.json`;

async function writeStatus(payload) {
  await s3.send(
    new PutObjectCommand({
      Bucket: bucket,
      Key: statusKey,
      ContentType: "application/json",
      Body: JSON.stringify({
        jobId,
        outputFileName,
        actionsUrl: runUrl || undefined,
        updatedAt: new Date().toISOString(),
        ...payload,
      }),
    })
  );
}

async function streamToString(stream) {
  const chunks = [];
  for await (const chunk of stream) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
  }
  return Buffer.concat(chunks).toString("utf-8");
}

function sanitizeAssetName(key, fallback) {
  const base = path.basename(key || fallback).replace(/[^a-zA-Z0-9._-]/g, "_");
  return base || fallback;
}

async function downloadS3ToLocalFile(s3Key, localAbsPath) {
  fs.mkdirSync(path.dirname(localAbsPath), { recursive: true });
  const obj = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: s3Key }));
  await pipeline(obj.Body, fs.createWriteStream(localAbsPath));
  const stats = fs.statSync(localAbsPath);
  const mb = (stats.size / (1024 * 1024)).toFixed(2);
  console.log(`Downloaded s3://${bucket}/${s3Key} -> ${localAbsPath} (${mb} MB)`);
}

async function prepare() {
  if (!propsS3Key) {
    throw new Error("Missing PROPS_S3_KEY.");
  }
  await writeStatus({
    status: "rendering",
    progress: 10,
    message: "Downloading video & edit assets from S3 to runner disk...",
  });

  const obj = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: propsS3Key }));
  const rawJson = await streamToString(obj.Body);
  const parsed = JSON.parse(rawJson);

  const inputProps = parsed.inputProps || parsed;
  const videoS3Key = parsed.videoS3Key || "";
  const assetsDir = path.resolve("public/gh-assets");
  fs.mkdirSync(assetsDir, { recursive: true });

  // Download main video locally once so Remotion reads from disk (0ms latency, no proxy timeout)
  if (videoS3Key && videoS3Key.startsWith("uploads/")) {
    const fileName = sanitizeAssetName(videoS3Key, "main-video.mp4");
    const localPath = path.join(assetsDir, fileName);
    await downloadS3ToLocalFile(videoS3Key, localPath);
    inputProps.videoSrc = `gh-assets/${fileName}`;
  } else if (
    typeof inputProps.videoSrc === "string" &&
    inputProps.videoSrc.includes(".amazonaws.com/uploads/")
  ) {
    // Fallback: extract key from presigned S3 URL if videoS3Key wasn't passed
    const match = inputProps.videoSrc.match(/\.amazonaws\.com\/([^?]+)/);
    if (match && match[1]) {
      const extractedKey = decodeURIComponent(match[1]);
      if (extractedKey.startsWith("uploads/")) {
        const fileName = sanitizeAssetName(extractedKey, "main-video.mp4");
        const localPath = path.join(assetsDir, fileName);
        await downloadS3ToLocalFile(extractedKey, localPath);
        inputProps.videoSrc = `gh-assets/${fileName}`;
      }
    }
  }

  // Download all popup media assets locally once & sanitize any inline SVG data URIs
  if (inputProps.aiEditPlan && Array.isArray(inputProps.aiEditPlan.mediaPopups)) {
    const downloadedKeys = new Map();
    for (let i = 0; i < inputProps.aiEditPlan.mediaPopups.length; i++) {
      const popup = inputProps.aiEditPlan.mediaPopups[i];
      if (!popup || popup.enabled === false) continue;

      if (typeof popup.s3Key === "string" && popup.s3Key.startsWith("uploads/")) {
        if (downloadedKeys.has(popup.s3Key)) {
          popup.src = downloadedKeys.get(popup.s3Key);
          continue;
        }
        const fileName = `popup-${i}-${sanitizeAssetName(popup.s3Key, `asset-${i}`)}`;
        const localPath = path.join(assetsDir, fileName);
        await downloadS3ToLocalFile(popup.s3Key, localPath);
        const localRel = `gh-assets/${fileName}`;
        downloadedKeys.set(popup.s3Key, localRel);
        popup.src = localRel;
        continue;
      }

      // Sanitize inline AI-generated SVG data URIs so Chromium never fails with EncodingError
      if (typeof popup.src === "string" && popup.src.startsWith("data:image/svg+xml")) {
        try {
          let svgText = "";
          if (popup.src.includes(";base64,")) {
            const b64 = popup.src.split(";base64,")[1] || "";
            svgText = Buffer.from(b64, "base64").toString("utf-8");
          } else if (popup.src.includes(",")) {
            svgText = decodeURIComponent(popup.src.split(",").slice(1).join(","));
          }

          // Clean common AI XML mistakes: bare '&', missing xmlns, stray control chars
          svgText = svgText
            .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, "")
            .replace(/&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);)/g, "&amp;")
            .trim();

          if (!svgText.toLowerCase().includes("<svg") || !svgText.toLowerCase().includes("</svg>")) {
            console.warn(`Disabling malformed SVG popup[${i}] (${popup.fileName || popup.id}): missing <svg> root.`);
            popup.enabled = false;
            continue;
          }

          if (!/\bxmlns\s*=\s*["']http:\/\/www\.w3\.org\/2000\/svg["']/i.test(svgText)) {
            svgText = svgText.replace(/<svg\b/i, '<svg xmlns="http://www.w3.org/2000/svg"');
          }

          // Verify balanced tags heuristically: reject obvious raw HTML/markdown leak
          if (svgText.includes("```")) {
            console.warn(`Disabling malformed SVG popup[${i}] (${popup.fileName || popup.id}): contains markdown fence.`);
            popup.enabled = false;
            continue;
          }

          const fileName = `popup-svg-${i}.svg`;
          const localPath = path.join(assetsDir, fileName);
          fs.writeFileSync(localPath, svgText, "utf-8");

          // Strict XML validation via built-in python3 ElementTree (catches unclosed tags, duplicate attrs, bad entities)
          try {
            const { execFileSync } = await import("node:child_process");
            execFileSync("python3", ["-c", "import xml.etree.ElementTree as ET, sys; ET.parse(sys.argv[1])", localPath], {
              stdio: "pipe",
            });
          } catch (xmlErr) {
            const detail =
              xmlErr && typeof xmlErr === "object" && "stderr" in xmlErr
                ? String(xmlErr.stderr || "").trim()
                : String(xmlErr);
            console.warn(`Disabling invalid XML SVG popup[${i}] (${popup.fileName || popup.id}): ${detail}`);
            fs.rmSync(localPath, { force: true });
            popup.enabled = false;
            continue;
          }

          popup.src = `gh-assets/${fileName}`;
          console.log(`Validated inline SVG popup[${i}] -> ${localPath} (${svgText.length} chars)`);
        } catch (svgErr) {
          console.warn(`Disabling unreadable SVG popup[${i}]:`, svgErr instanceof Error ? svgErr.message : String(svgErr));
          popup.enabled = false;
        }
      }
    }
  }

  fs.mkdirSync(path.resolve("tmp-render"), { recursive: true });
  fs.writeFileSync(
    path.resolve("tmp-render/props.resolved.json"),
    JSON.stringify(inputProps),
    "utf-8"
  );
  await writeStatus({
    status: "rendering",
    progress: 25,
    message: "Rendering 1080p MP4 from local runner disk...",
  });
  console.log("Prepared tmp-render/props.resolved.json with local assets.");
}

async function complete() {
  const filePath = path.resolve(localOutputPath);
  if (!fs.existsSync(filePath)) {
    throw new Error(`Rendered MP4 not found at ${filePath}`);
  }
  const s3Key = `renders/jobs/${jobId}/${outputFileName}`;
  const stats = fs.statSync(filePath);
  const fileSizeMb = Number((stats.size / (1024 * 1024)).toFixed(2));

  await s3.send(
    new PutObjectCommand({
      Bucket: bucket,
      Key: s3Key,
      ContentType: "video/mp4",
      ContentLength: stats.size,
      Body: fs.createReadStream(filePath),
    })
  );

  await writeStatus({
    status: "done",
    progress: 100,
    s3Key,
    fileSizeMb,
    message: `Render complete (${fileSizeMb} MB)! Ready to download.`,
    completedAt: new Date().toISOString(),
  });
  console.log(`Uploaded rendered MP4 to s3://${bucket}/${s3Key} (${fileSizeMb} MB)`);
}

async function fail() {
  const message = process.env.ERROR_MESSAGE || "GitHub Actions render failed. Check workflow logs.";
  await writeStatus({
    status: "error",
    progress: 0,
    error: message,
  });
}

(async () => {
  try {
    if (action === "prepare") await prepare();
    else if (action === "complete") await complete();
    else if (action === "fail") await fail();
    else throw new Error(`Unknown action: ${action}`);
  } catch (err) {
    console.error(err);
    if (action !== "fail") {
      try {
        await writeStatus({
          status: "error",
          progress: 0,
          error: err instanceof Error ? err.message : String(err),
        });
      } catch {
        // ignore secondary status error
      }
    }
    process.exit(1);
  }
})();
