import { NextRequest, NextResponse } from "next/server";
import {
  configFromBody,
  upstreamHeaders,
  CORS_HEADERS,
} from "@/lib/proxy";
import {
  executeSearch,
  executeWebSearches,
  enrichSourcesForList,
  enrichSourcesWithDeepContent,
  resolveBraveApiKey,
} from "@/lib/search/brave";
import { enhanceSearchQuery } from "@/lib/search/query-enhance";
import { finalizeVisualMode, planTurn } from "@/lib/search/coordinator";
import {
  imagePlanFromOrchestrator,
  runOrchestrator,
  type RouterUiHint,
} from "@/lib/search/orchestrator";
import { buildAugmentedSystemPrompt } from "@/lib/search/prompt";
import { routerWantsSearch } from "@/lib/search/router";
import { encodeMetaLine, encodeStatusLine } from "@/lib/search/stream-protocol";
import type { ImageSearchPlan } from "@/lib/search/coordinator";
import type { OllamaChatMessage } from "@/types";
import type {
  AgentPipelineStatus,
  AgentStreamMeta,
  OrchestratorDecisionMeta,
  SearchMode,
  SearchSource,
} from "@/types";
import { reqLog } from "@/lib/request-log";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: CORS_HEADERS });
}

function lastAssistantSnippet(messages: OllamaChatMessage[]): string {
  const last = [...messages].reverse().find((m) => m.role === "assistant");
  return last?.content?.trim() ?? "";
}

function parseSearchMode(value: unknown): SearchMode {
  if (
    value === "always" ||
    value === "never" ||
    value === "auto" ||
    value === "aggressive"
  ) {
    return value;
  }
  return "auto";
}

type StatusEmitter = (state: AgentPipelineStatus, message: string) => void;

const BLACKLISTED_SOURCE_DOMAINS = [
  "fed-space.com",
  "memory-beta.wikia.com",
  "memory-beta.fandom.com",
];

function filterBlacklistedSources(sources: SearchSource[]): SearchSource[] {
  return sources.filter((source) => {
    try {
      const host = new URL(source.url).hostname.toLowerCase();
      return !BLACKLISTED_SOURCE_DOMAINS.some(
        (domain) => host === domain || host.endsWith(`.${domain}`)
      );
    } catch {
      return true;
    }
  });
}

interface PipelineInput {
  host: string;
  apiKey: string;
  braveKey: string;
  conversationMessages: OllamaChatMessage[];
  rawUserQuery: string;
  priorImageUrls: string[];
  searchMode: SearchMode;
  routerModel: string;
  debugMode: boolean;
  userSystemPrompt: string;
  emitStatus: StatusEmitter;
}

interface PipelineResult {
  meta: AgentStreamMeta;
  upstreamMessages: OllamaChatMessage[];
  systemContent: string;
}

async function runAgentPipeline(input: PipelineInput): Promise<PipelineResult> {
  const {
    host,
    apiKey,
    braveKey,
    conversationMessages,
    rawUserQuery,
    priorImageUrls,
    searchMode,
    routerModel,
    debugMode,
    userSystemPrompt,
    emitStatus,
  } = input;

  let sources: AgentStreamMeta["sources"] = [];
  let images: AgentStreamMeta["images"] = [];
  let searchError: string | undefined;
  let imageError: string | undefined;
  let searchMs: number | undefined;
  let imageMs: number | undefined;
  const draftPlan = planTurn(
    conversationMessages,
    rawUserQuery,
    [],
    priorImageUrls
  );

  let runWebSearch = draftPlan.needsWebSearch;
  let searchReason = draftPlan.searchDecision.reason;
  let searchConfidence = draftPlan.searchDecision.confidence;
  let routerUsed = false;
  let orchestratorMeta: OrchestratorDecisionMeta | undefined;
  let overrideWebQuery = "";
  let overrideImagePlan: ImageSearchPlan | null = null;
  let watchdogUiHint: RouterUiHint | undefined;
  // When watchdog explicitly decides no image, suppress the heuristic plan.
  let watchdogSuppressImage = false;

  emitStatus("routing", "Evaluating query intent...");

  if (searchMode === "aggressive") {

    if (!routerModel) {
      searchReason = "aggressive mode requires orchestrator model in Settings";
      runWebSearch = draftPlan.needsWebSearch;
    } else {
      const orchResult = await runOrchestrator(
        host,
        apiKey,
        routerModel,
        rawUserQuery,
        lastAssistantSnippet(conversationMessages)
      );

      routerUsed = true;

      const orch = orchResult.plan;
      if (orch) {
        runWebSearch = orch.webSearch;
        overrideWebQuery =
          orch.optimizedSearchQuery || draftPlan.webSearchQuery;
        watchdogUiHint = orch.uiHint;
        searchReason = `watchdog: ${orch.intent} (${orch.uiHint})`;
        searchConfidence = "high";
        orchestratorMeta = {
          intent: orch.intent,
          uiHint: orch.uiHint,
          webSearch: orch.webSearch,
          optimizedSearchQuery: orch.optimizedSearchQuery,
          imageSearch: orch.imageSearch,
          imageQuery: orch.imageQuery,
          reason: searchReason,
          watchdogRaw: orchResult.raw,
        };

        if (orch.imageSearch) {
          overrideImagePlan = imagePlanFromOrchestrator(
            orch.imageQuery,
            priorImageUrls
          );
        } else {
          // Watchdog explicitly ruled out images — don't let heuristics override.
          watchdogSuppressImage = true;
        }
      } else {
        runWebSearch = draftPlan.needsWebSearch;
        const failReason = orchResult.error ?? "unknown";
        searchReason = `watchdog failed (${failReason}) — using heuristics`;
        searchConfidence = "low";
        if (orchResult.raw) {
          console.warn("[watchdog] raw output:", orchResult.raw);
        }
      }
    }
  } else if (searchMode === "always") {
    runWebSearch = true;
    searchReason = "search mode: always";
    searchConfidence = "high";
  } else if (searchMode === "never") {
    runWebSearch = false;
    searchReason = "search mode: never";
    searchConfidence = "high";
  } else if (
    !runWebSearch &&
    searchConfidence === "low" &&
    routerModel
  ) {
    const wants = await routerWantsSearch(
      host,
      apiKey,
      routerModel,
      rawUserQuery,
      lastAssistantSnippet(conversationMessages)
    );
    routerUsed = true;
    if (wants) {
      runWebSearch = true;
      searchReason = "router model: YES";
      searchConfidence = "low";
    } else {
      searchReason = "router model: NO";
    }
  }

  const webQuery =
    overrideWebQuery || draftPlan.webSearchQuery;
  const finalSearchQuery = enhanceSearchQuery(webQuery);

  const imagePlanEarly = watchdogSuppressImage
    ? null
    : overrideImagePlan ?? draftPlan.imageSearch;

  const needsWeb = runWebSearch && !!finalSearchQuery && !!braveKey;
  const needsImage = !!imagePlanEarly && !!braveKey;

  if (runWebSearch && !braveKey) {
    searchError = "Brave Search API key is not configured";
  } else if (needsWeb || needsImage) {
    emitStatus("searching", "Querying live web endpoints...");
    const t0 = Date.now();

    const webTask = async (): Promise<{
      sources: SearchSource[];
      searchError?: string;
    }> => {
      if (!needsWeb) return { sources: [] };
      try {
        if (draftPlan.exhaustiveList && !overrideWebQuery) {
          const queries = [
            enhanceSearchQuery(draftPlan.webSearchQuery),
            ...draftPlan.supplementalWebQueries.map(enhanceSearchQuery),
          ];
          let batch = await executeWebSearches(queries, braveKey, 10);
          batch = await enrichSourcesForList(batch);
          batch = filterBlacklistedSources(batch);
          batch = await enrichSourcesWithDeepContent(batch);
          return { sources: batch };
        }
        const webOnly = await executeSearch(finalSearchQuery, null, braveKey);
        let batch = webOnly.sources;
        if (webOnly.searchError) {
          return { sources: batch, searchError: webOnly.searchError };
        }
        batch = filterBlacklistedSources(batch);
        batch = await enrichSourcesWithDeepContent(batch);
        return { sources: batch };
      } catch (err) {
        return {
          sources: [],
          searchError:
            err instanceof Error ? err.message : "Web search failed",
        };
      }
    };

    const imageTask = async (): Promise<{
      images: AgentStreamMeta["images"];
      imageError?: string;
      fallbackSources: SearchSource[];
    }> => {
      if (!needsImage || !imagePlanEarly) {
        return { images: [], fallbackSources: [] };
      }
      try {
        const withImages = await executeSearch(
          "",
          imagePlanEarly,
          braveKey,
          { skipWeb: true }
        );
        return {
          images: withImages.images,
          imageError: withImages.imageError,
          fallbackSources: withImages.sources,
        };
      } catch (err) {
        return {
          images: [],
          imageError:
            err instanceof Error ? err.message : "Image search failed",
          fallbackSources: [],
        };
      }
    };

    const [webResult, imageResult] = await Promise.all([
      webTask(),
      imageTask(),
    ]);

    sources = webResult.sources;
    searchError = webResult.searchError;
    images = imageResult.images;
    imageError = imageResult.imageError;
    if (!sources.length && runWebSearch && imageResult.fallbackSources.length) {
      sources = imageResult.fallbackSources;
    }

    searchMs = Date.now() - t0;
    imageMs = Date.now() - t0;
  }

  const turnPlan = planTurn(
    conversationMessages,
    rawUserQuery,
    sources,
    priorImageUrls
  );

  const visualMode = finalizeVisualMode(turnPlan, images.length);

  emitStatus("injecting", "Purifying and binding verified context...");

  const systemContent = buildAugmentedSystemPrompt(
    userSystemPrompt,
    turnPlan,
    sources,
    visualMode,
    searchError,
    runWebSearch,
    watchdogUiHint
  );

  const upstreamMessages: OllamaChatMessage[] = [
    { role: "system", content: systemContent },
    ...conversationMessages,
  ];

  const meta: AgentStreamMeta = {
    sources,
    images,
    query: runWebSearch ? finalSearchQuery : "",
    searchDecision: {
      ran: runWebSearch,
      reason: searchReason,
      confidence: searchConfidence,
      routerUsed,
      mode: searchMode,
      ...(orchestratorMeta ? { orchestrator: orchestratorMeta } : {}),
    },
    ...(searchError ? { searchError } : {}),
    ...(imageError ? { imageError } : {}),
    ...(debugMode
      ? {
          debug: {
            upstreamMessages,
            ...(searchMs !== undefined ? { searchMs } : {}),
            ...(imageMs !== undefined ? { imageMs } : {}),
          },
        }
      : {}),
  };

  return { meta, upstreamMessages, systemContent };
}

export async function POST(req: NextRequest) {
  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
  }

  const { host, apiKey } = configFromBody(body);
  const {
    _host: _,
    _apiKey: __,
    _braveApiKey,
    _systemPrompt,
    _priorImageUrls,
    _searchMode,
    _routerModel,
    _debugMode,
    ...ollamaBody
  } = body as {
    _host?: string;
    _apiKey?: string;
    _braveApiKey?: string;
    _systemPrompt?: string;
    _priorImageUrls?: string[];
    _searchMode?: SearchMode;
    _routerModel?: string;
    _debugMode?: boolean;
    model?: string;
    messages?: OllamaChatMessage[];
    [key: string]: unknown;
  };

  if (!ollamaBody.model) {
    return NextResponse.json({ error: "model is required" }, { status: 400 });
  }

  const conversationMessages = (
    (ollamaBody.messages ?? []) as OllamaChatMessage[]
  ).filter((m) => m.role !== "system");

  const lastUser = [...conversationMessages]
    .reverse()
    .find((m) => m.role === "user");

  const rawUserQuery = (lastUser?.content ?? "").trim();
  const braveKey = resolveBraveApiKey(
    typeof _braveApiKey === "string" ? _braveApiKey : undefined
  );
  const priorImageUrls = Array.isArray(_priorImageUrls)
    ? _priorImageUrls.filter((u): u is string => typeof u === "string")
    : [];
  const searchMode = parseSearchMode(_searchMode);
  const routerModel =
    typeof _routerModel === "string" ? _routerModel.trim() : "";
  const debugMode = _debugMode === true;
  const userSystemPrompt =
    typeof _systemPrompt === "string" ? _systemPrompt : "";

  reqLog("agent request", {
    model: ollamaBody.model,
    host,
    searchMode,
    debugMode,
    query: rawUserQuery.slice(0, 120),
  });

  const encoder = new TextEncoder();

  const stream = new ReadableStream({
    async start(controller) {
      const emitStatus: StatusEmitter = (state, message) => {
        reqLog("status", { state, message });
        controller.enqueue(
          encoder.encode(encodeStatusLine({ redstone_status: state, message }))
        );
      };

      try {
        const pipeline = await runAgentPipeline({
          host,
          apiKey,
          braveKey,
          conversationMessages,
          rawUserQuery,
          priorImageUrls,
          searchMode,
          routerModel,
          debugMode,
          userSystemPrompt,
          emitStatus,
        });

        controller.enqueue(encoder.encode(encodeMetaLine(pipeline.meta)));

        reqLog("pipeline complete", {
          searchRan: pipeline.meta.searchDecision?.ran,
          searchReason: pipeline.meta.searchDecision?.reason,
          sources: pipeline.meta.sources?.length ?? 0,
          images: pipeline.meta.images?.length ?? 0,
        });

        reqLog("ollama stream start", { model: ollamaBody.model, host });

        const upstream = await fetch(`${host}/api/chat`, {
          method: "POST",
          headers: upstreamHeaders(apiKey),
          body: JSON.stringify({
            ...ollamaBody,
            messages: pipeline.upstreamMessages,
            stream: true,
          }),
        });

        if (!upstream.ok) {
          const text = await upstream.text();
          reqLog("ollama error", {
            status: upstream.status,
            body: text.slice(0, 200),
          });
          controller.enqueue(
            encoder.encode(
              JSON.stringify({
                error:
                  text.slice(0, 300) || `Ollama ${upstream.status}`,
              }) + "\n"
            )
          );
          controller.close();
          return;
        }

        if (!upstream.body) {
          controller.enqueue(
            encoder.encode(JSON.stringify({ error: "No upstream body" }) + "\n")
          );
          controller.close();
          return;
        }

        const reader = upstream.body.getReader();
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            controller.enqueue(value);
          }
        } finally {
          reader.releaseLock();
        }
        reqLog("ollama stream complete", { model: ollamaBody.model });
        controller.close();
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        reqLog("agent error", { error: msg });
        controller.enqueue(
          encoder.encode(JSON.stringify({ error: msg }) + "\n")
        );
        controller.close();
      }
    },
  });

  return new NextResponse(stream, {
    status: 200,
    headers: {
      "Content-Type": "application/x-ndjson",
      "Cache-Control": "no-cache, no-transform",
      "X-Accel-Buffering": "no",
      ...CORS_HEADERS,
    },
  });
}
