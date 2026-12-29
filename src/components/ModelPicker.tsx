"use client";

import {
  Button,
  Menu,
  MenuDivider,
  MenuGroup,
  MenuGroupHeader,
  MenuItem,
  MenuItemRadio,
  MenuList,
  MenuPopover,
  MenuTrigger,
  Tooltip,
} from "@fluentui/react-components";
import { ArrowClockwiseRegular, BrainCircuitRegular, ChevronDownRegular, CodeRegular, GlobeRegular, ImageSparkleRegular, PersonNoteRegular } from "@fluentui/react-icons";
import { useChat, useCurrentModel } from "@/lib/chat";
import { useSettings } from "@/lib/settings";
import type { ModelInfo, SearchMode, ThinkLevel } from "@/lib/types";

function ctxLabel(n: number) {
  return n >= 1024 ? `${Math.round(n / 1024)}K` : String(n);
}

export function modelDetails(m: ModelInfo): string {
  const caps = [
    m.capabilities.includes("tools") && "tools",
    m.capabilities.includes("vision") && "images",
    m.capabilities.includes("thinking") && "reasoning",
  ].filter(Boolean);
  return [m.provider, m.parameterSize, m.quantization, m.contextLength ? `${ctxLabel(m.contextLength)} context` : "", caps.length ? caps.join(", ") : ""]
    .filter(Boolean)
    .join(", ");
}

/** "qwen4:35b-a3b-64k" -> "Qwen4 35B": the way assistant apps name their models (as the iPhone app does). */
export function shortModelName(name: string): string {
  const [base, tag = ""] = name.split(":");
  // "gemini-3.8-flash-lite" -> "Gemini 3.8 Flash Lite", "kimi-k3.1-pro" -> "Kimi K3.1 Pro", "glm-5.3-flash" -> "GLM 5.3 Flash"
  if (/^(gemini|kimi|grok|qwen|venice)-/i.test(base)) return base.split("-").map((w) => w[0].toUpperCase() + w.slice(1)).join(" ");
  const pretty = base
    .replace(/^qwen/i, "Qwen")
    .replace(/^gemma/i, "Gemma")
    .replace(/^llama/i, "Llama")
    .replace(/^deepseek/i, "DeepSeek")
    .replace(/^mistral/i, "Mistral")
    .replace(/^phi/i, "Phi")
    .replace(/^glm-?(.*)$/i, (_, rest: string) => `GLM ${rest.split("-").map((w) => (w ? w[0].toUpperCase() + w.slice(1) : w)).join(" ")}`);
  const size = tag.match(/^(\d+(?:\.\d+)?)b\b/i);
  return size ? `${pretty} ${size[1]}B` : pretty;
}

/**
 * The short name, plus whatever sets this model apart from others with the same short name: "Qwen4 35B 64K" beside
 * "Qwen4 35B", "Qwen3 30B Thinking" beside "Qwen3 30B Instruct". The full name when nothing does.
 */
export function distinctModelName(name: string, all: string[]): string {
  const short = shortModelName(name);
  const twins = all.filter((n) => n !== name && shortModelName(n) === short);
  if (!twins.length) return short;
  const parts = (n: string) => (n.split(":")[1] ?? "").toLowerCase().split(/[-_]/).filter((p) => p && !/^\d+(\.\d+)?b$/.test(p));
  const extra = (n: string, others: string[]) => parts(n).filter((p) => others.every((o) => !parts(o).includes(p)));
  const mine = extra(name, twins);
  if (!mine.length && twins.some((t) => !extra(t, all.filter((n) => n !== t && shortModelName(n) === short)).length)) return name;
  return [short, ...mine.map((p) => (/\d/.test(p) ? p.toUpperCase() : p[0].toUpperCase() + p.slice(1)))].join(" ");
}

export function ModelPicker({ inHeader = false }: { inHeader?: boolean }) {
  const models = useChat((s) => s.models);
  const loaded = useChat((s) => s.loadedModels);
  const error = useChat((s) => s.modelsError);
  const refresh = useChat((s) => s.refreshModels);
  const setModel = useChat((s) => s.setModel);
  const current = useCurrentModel();
  const label = current
    ? inHeader
      ? distinctModelName(current.name, models.map((m) => m.name))
      : current.name
    : error
      ? "Ollama unavailable"
      : "Loading models";

  return (
    <Menu
      checkedValues={{ model: current ? [current.name] : [] }}
      onCheckedValueChange={(_, d) => d.checkedItems[0] && setModel(d.checkedItems[0])}
      onOpenChange={(_, d) => d.open && void refresh()}
      positioning={inHeader ? "below-start" : "above-start"}
    >
      <MenuTrigger disableButtonEnhancement>
        <Button
          appearance="subtle"
          size={inHeader ? "medium" : "small"}
          iconPosition="after"
          icon={<ChevronDownRegular />}
          className={inHeader ? "picker-button header-pill" : "picker-button"}
          title={current?.name}
        >
          <span className="picker-label">{label}</span>
        </Button>
      </MenuTrigger>
      <MenuPopover className="model-menu">
        <MenuList>
          {error && <MenuItem disabled>{error}</MenuItem>}
          {models.map((m) => (
            <MenuItemRadio key={m.name} name="model" value={m.name} secondaryContent={loaded.includes(m.name) ? "loaded" : undefined}>
              <div className="model-item">
                <span className="model-name">{m.name}</span>
                <span className="model-meta">{modelDetails(m)}</span>
              </div>
            </MenuItemRadio>
          ))}
          <MenuDivider />
          <MenuItem icon={<ArrowClockwiseRegular />} onClick={() => void refresh()}>
            Refresh list
          </MenuItem>
        </MenuList>
      </MenuPopover>
    </Menu>
  );
}

const LEVEL_LABEL: Record<string, string> = {
  false: "Off",
  true: "On",
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra high",
  max: "Max",
};

export function ReasoningPicker() {
  const model = useCurrentModel();
  const chosen = useSettings((s) => (model ? s.think[model.name] : undefined));
  const setThink = useSettings((s) => s.setThink);
  if (!model?.thinkLevels.length) return null;
  const value = chosen ?? model.thinkDefault ?? true;

  return (
    <Menu
      checkedValues={{ think: [String(value)] }}
      onCheckedValueChange={(_, d) => {
        const v = d.checkedItems[0];
        const level = (v === "false" ? false : v === "true" ? true : v) as ThinkLevel;
        setThink(model.name, level);
      }}
      positioning="above-start"
    >
      <MenuTrigger disableButtonEnhancement>
        <Tooltip content="How long the model reasons before answering" relationship="description">
          <Button appearance="subtle" size="small" icon={<BrainCircuitRegular />}>
            {LEVEL_LABEL[String(value)] ?? String(value)}
          </Button>
        </Tooltip>
      </MenuTrigger>
      <MenuPopover>
        <MenuList>
          <MenuGroup>
            <MenuGroupHeader>Reasoning</MenuGroupHeader>
            {model.thinkLevels.map((lvl) => (
              <MenuItemRadio key={String(lvl)} name="think" value={String(lvl)}>
                {LEVEL_LABEL[String(lvl)] ?? String(lvl)}
                {lvl === model.thinkDefault ? " (default)" : ""}
              </MenuItemRadio>
            ))}
          </MenuGroup>
        </MenuList>
      </MenuPopover>
    </Menu>
  );
}

const SEARCH_LABEL: Record<SearchMode, string> = { auto: "Web: auto", always: "Web: always", off: "Web: off" };

export function ToolsPicker() {
  const model = useCurrentModel();
  const searchMode = useSettings((s) => s.searchMode);
  const imageTool = useSettings((s) => s.imageTool);
  const pythonTool = useSettings((s) => s.pythonTool !== false);
  const memory = useSettings((s) => s.memory !== false);
  const update = useSettings((s) => s.update);
  const canTools = !!model?.capabilities.includes("tools");

  return (
    <Menu
      checkedValues={{ search: [searchMode], image: imageTool ? ["on"] : [] }}
      onCheckedValueChange={(_, d) => {
        if (d.name === "search") update({ searchMode: d.checkedItems[0] as SearchMode });
        if (d.name === "image") update({ imageTool: d.checkedItems.includes("on") });
      }}
      positioning="above-start"
    >
      <MenuTrigger disableButtonEnhancement>
        <Button appearance="subtle" size="small" icon={<GlobeRegular />}>
          {SEARCH_LABEL[searchMode]}
        </Button>
      </MenuTrigger>
      <MenuPopover>
        <MenuList>
          <MenuGroup>
            <MenuGroupHeader>Web search</MenuGroupHeader>
            <MenuItemRadio name="search" value="auto" secondaryContent={canTools ? undefined : "needs tools"}>
              Auto, the model decides
            </MenuItemRadio>
            <MenuItemRadio name="search" value="always">
              Search every message
            </MenuItemRadio>
            <MenuItemRadio name="search" value="off">
              Off
            </MenuItemRadio>
          </MenuGroup>
          <MenuDivider />
          <MenuItem disabled={!canTools} icon={<ImageSparkleRegular />} onClick={() => update({ imageTool: !imageTool })} secondaryContent={imageTool ? "on" : "off"}>
            Let the model create images
          </MenuItem>
          <MenuItem disabled={!canTools} icon={<CodeRegular />} onClick={() => update({ pythonTool: !pythonTool })} secondaryContent={pythonTool ? "on" : "off"}>
            Let the model run Python
          </MenuItem>
          <MenuItem disabled={!canTools} icon={<PersonNoteRegular />} onClick={() => update({ memory: !memory })} secondaryContent={memory ? "on" : "off"}>
            Memory across chats
          </MenuItem>
        </MenuList>
      </MenuPopover>
    </Menu>
  );
}
