import "server-only";
import { execFile } from "child_process";
import { promisify } from "util";
import { randomUUID } from "crypto";
import { config } from "./config";
import { unloadAllModels } from "./ollama";
import type { ImageAspect, ImageEvent, ImageJobSpec } from "@/lib/types";

const run = promisify(execFile);

/**
 * Z-Image settings tuned on this PC (Nov 7, 2026):
 * base  = most photographic: dpmpp_2m + beta, 40 steps, CFG 4, shift 3, about 2.25 MP.
 * turbo = polished and fast:  dpmpp_sde + beta, 9 steps, CFG 1, shift 3, about 4 MP.
 */
const PRESETS = {
  photo: { unet: "z_image_bf16.safetensors", steps: 40, cfg: 4, sampler: "dpmpp_2m", scheduler: "beta", prefix: "redstone/photo" },
  fast: { unet: "z_image_turbo_bf16.safetensors", steps: 9, cfg: 1, sampler: "dpmpp_sde", scheduler: "beta", prefix: "redstone/fast" },
} as const;

const SIZES: Record<"photo" | "fast", Record<ImageAspect, [number, number]>> = {
  photo: {
    square: [1536, 1536],
    portrait: [1344, 1728],
    landscape: [1728, 1344],
    wide: [2048, 1152],
    ultrawide: [2464, 896],
  },
  fast: {
    square: [2048, 2048],
    portrait: [1728, 2304],
    landscape: [2304, 1728],
    wide: [2688, 1536],
    ultrawide: [3072, 1280],
  },
};

const NEGATIVE_DEFAULT = "blurry, low quality, watermark, text, jpeg artifacts, deformed hands";

function workflow(spec: ImageJobSpec, seed: number) {
  const p = PRESETS[spec.quality];
  const [width, height] = SIZES[spec.quality][spec.aspect];
  return {
    graph: {
      unet: { class_type: "UNETLoader", inputs: { unet_name: p.unet, weight_dtype: "default" } },
      shift: { class_type: "ModelSamplingAuraFlow", inputs: { shift: 3, model: ["unet", 0] } },
      clip: { class_type: "CLIPLoader", inputs: { clip_name: "qwen_3_4b.safetensors", type: "lumina2", device: "default" } },
      vae: { class_type: "VAELoader", inputs: { vae_name: "ae.safetensors" } },
      pos: { class_type: "CLIPTextEncode", inputs: { text: spec.prompt, clip: ["clip", 0] } },
      neg: { class_type: "CLIPTextEncode", inputs: { text: spec.negativePrompt || NEGATIVE_DEFAULT, clip: ["clip", 0] } },
      latent: { class_type: "EmptySD3LatentImage", inputs: { width, height, batch_size: 1 } },
      sample: {
        class_type: "KSampler",
        inputs: {
          seed,
          steps: p.steps,
          cfg: p.cfg,
          sampler_name: p.sampler,
          scheduler: p.scheduler,
          denoise: 1,
          model: ["shift", 0],
          positive: ["pos", 0],
          negative: ["neg", 0],
          latent_image: ["latent", 0],
        },
      },
      decode: { class_type: "VAEDecode", inputs: { samples: ["sample", 0], vae: ["vae", 0] } },
      save: { class_type: "SaveImage", inputs: { filename_prefix: p.prefix, images: ["decode", 0] } },
    },
    width,
    height,
    steps: p.steps,
  };
}

async function comfyUp(): Promise<boolean> {
  try {
    const res = await fetch(`${config.comfyUrl}/system_stats`, { signal: AbortSignal.timeout(2500), cache: "no-store" });
    return res.ok;
  } catch {
    return false;
  }
}

/** Start ComfyUI through its scheduled task (runs as the desktop user) and wait for it to answer. */
async function ensureComfy(emit: (e: ImageEvent) => void, signal: AbortSignal): Promise<void> {
  if (await comfyUp()) return;
  emit({ t: "status", phase: "Starting ComfyUI" });
  try {
    await run("schtasks.exe", ["/Run", "/TN", config.comfyTask], { windowsHide: true, timeout: 15_000 });
  } catch {
    throw new Error(`ComfyUI isn't running and the "${config.comfyTask}" task couldn't be started.`);
  }
  const deadline = Date.now() + 180_000;
  while (Date.now() < deadline) {
    if (signal.aborted) throw new Error("Cancelled");
    if (await comfyUp()) return;
    await new Promise((r) => setTimeout(r, 2000));
  }
  throw new Error("ComfyUI didn't come up within 3 minutes.");
}

async function freeVramMiB(): Promise<number | null> {
  try {
    const { stdout } = await run("nvidia-smi", ["--query-gpu=memory.free", "--format=csv,noheader,nounits"], {
      windowsHide: true,
      timeout: 10_000,
    });
    return Number.parseInt(stdout.trim().split(/\r?\n/)[0], 10);
  } catch {
    return null;
  }
}

/** Z-Image bf16 needs about 12 GB for the diffusion model plus working memory. */
const REQUIRED_VRAM_MIB = 15_000;

/** One generation at a time; the GPU can't hold two diffusion jobs next to a chat model. Shared per process. */
const lock = ((globalThis as unknown as { __redstoneComfy?: { chain: Promise<unknown>; queued: number } }).__redstoneComfy ??= {
  chain: Promise.resolve(),
  queued: 0,
});

export function generateImage(spec: ImageJobSpec, emit: (e: ImageEvent) => void, signal: AbortSignal): Promise<void> {
  lock.queued++;
  const ahead = lock.queued - 1;
  if (ahead > 0) emit({ t: "status", phase: `Waiting for ${ahead} image${ahead > 1 ? "s" : ""} ahead` });
  const job = lock.chain.then(() => runJob(spec, emit, signal)).finally(() => lock.queued--);
  lock.chain = job.catch(() => undefined);
  return job;
}

async function runJob(spec: ImageJobSpec, emit: (e: ImageEvent) => void, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return;
  const started = Date.now();
  await ensureComfy(emit, signal);

  emit({ t: "status", phase: "Freeing GPU memory" });
  await unloadAllModels();
  const free = await freeVramMiB();
  if (free !== null && free < REQUIRED_VRAM_MIB) {
    throw new Error(
      `The GPU has ${(free / 1024).toFixed(1)} GB free and an image needs about ${(REQUIRED_VRAM_MIB / 1024).toFixed(0)} GB. Another job is using it; try again when it finishes.`
    );
  }

  const seed = Math.floor(Math.random() * 2 ** 48);
  const wf = workflow(spec, seed);
  const clientId = randomUUID();

  // Live step progress comes over ComfyUI's websocket; completion is confirmed through /history.
  const ws = new WebSocket(`${config.comfyUrl.replace(/^http/, "ws")}/ws?clientId=${clientId}`);
  let promptId = "";
  let executionError = "";
  ws.addEventListener("message", (ev) => {
    if (typeof ev.data !== "string") return;
    try {
      const msg = JSON.parse(ev.data) as { type: string; data: Record<string, unknown> };
      if (msg.data?.prompt_id && msg.data.prompt_id !== promptId) return;
      if (msg.type === "progress") emit({ t: "progress", step: Number(msg.data.value), total: Number(msg.data.max) });
      if (msg.type === "executing" && msg.data.node === "decode") emit({ t: "status", phase: "Decoding" });
      if (msg.type === "execution_error") executionError = String(msg.data.exception_message ?? "ComfyUI reported an error");
    } catch {
      /* ignore non-JSON frames */
    }
  });
  await new Promise<void>((resolve) => {
    ws.addEventListener("open", () => resolve(), { once: true });
    ws.addEventListener("error", () => resolve(), { once: true });
    setTimeout(resolve, 5000);
  });

  try {
    emit({ t: "status", phase: "Loading the image model" });
    const res = await fetch(`${config.comfyUrl}/prompt`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prompt: wf.graph, client_id: clientId }),
    });
    const queuedRes = (await res.json().catch(() => ({}))) as { prompt_id?: string; error?: { message?: string }; node_errors?: unknown };
    if (!res.ok || !queuedRes.prompt_id) {
      throw new Error(queuedRes.error?.message || `ComfyUI rejected the workflow (${res.status}).`);
    }
    promptId = queuedRes.prompt_id;

    const deadline = Date.now() + 10 * 60_000;
    while (Date.now() < deadline) {
      if (signal.aborted) {
        await fetch(`${config.comfyUrl}/interrupt`, { method: "POST" }).catch(() => undefined);
        return;
      }
      if (executionError) throw new Error(executionError);
      const hist = (await fetch(`${config.comfyUrl}/history/${promptId}`, { cache: "no-store" })
        .then((r) => r.json())
        .catch(() => ({}))) as Record<string, { status?: { status_str?: string }; outputs?: Record<string, { images?: { filename: string; subfolder?: string; type?: string }[] }> }>;
      const entry = hist[promptId];
      if (entry?.status?.status_str === "error") throw new Error("ComfyUI reported an error while generating.");
      const image = entry?.outputs && Object.values(entry.outputs).flatMap((o) => o.images ?? [])[0];
      if (image) {
        const q = new URLSearchParams({ filename: image.filename, subfolder: image.subfolder ?? "", type: image.type ?? "output" });
        emit({
          t: "done",
          url: `/api/comfy-output?${q}`,
          width: wf.width,
          height: wf.height,
          seed,
          seconds: Math.round((Date.now() - started) / 1000),
        });
        return;
      }
      await new Promise((r) => setTimeout(r, 1000));
    }
    throw new Error("Image generation timed out after 10 minutes.");
  } finally {
    ws.close();
    // Hand the VRAM back so the next chat message doesn't wait on the diffusion model.
    await fetch(`${config.comfyUrl}/free`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ unload_models: true, free_memory: true }),
    }).catch(() => undefined);
  }
}

export async function comfyStatus(): Promise<{ running: boolean }> {
  return { running: await comfyUp() };
}
