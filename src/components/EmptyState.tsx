"use client";

import { useChat, useCurrentModel } from "@/lib/chat";
import { useSettings } from "@/lib/settings";
import { Composer } from "./Composer";
import { modelDetails } from "./ModelPicker";

function when(ts: number) {
  const d = new Date(ts);
  const today = new Date();
  return d.toDateString() === today.toDateString()
    ? d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })
    : d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

/** New chat: the composer front and centre, with the latest chats under it to pick up again. */
export function EmptyState() {
  const metas = useChat((s) => s.metas);
  const activeId = useChat((s) => s.activeId);
  const open = useChat((s) => s.open);
  const model = useCurrentModel();
  const name = useSettings((s) => s.displayName);
  const recent = metas.slice(0, 5);

  return (
    <div className="empty">
      <div className="empty-inner">
        <h1 className="empty-title">{name ? `What are we working on, ${name}?` : "What are we working on?"}</h1>
        {model && <p className="empty-model">{model.name}: {modelDetails(model)}</p>}
        <Composer key={activeId ?? "new"} />
        {recent.length > 0 && (
          <section className="recent" aria-label="Recent chats">
            <h2>Recent</h2>
            <ul>
              {recent.map((m) => (
                <li key={m.id}>
                  <button onClick={() => void open(m.id)}>
                    <span className="recent-title">{m.title}</span>
                    <span className="recent-when">{when(m.updatedAt)}</span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </div>
  );
}
