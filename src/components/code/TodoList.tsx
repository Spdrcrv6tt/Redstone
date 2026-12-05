"use client";

import { useState } from "react";
import { CheckmarkCircleFilled, ChevronRightRegular, CircleRegular, TaskListLtrRegular } from "@fluentui/react-icons";
import { Spinner } from "@fluentui/react-components";
import type { Todo } from "@/lib/code-agent";
import { useMediaQuery } from "@/lib/hooks";

export function TodoItems({ items, live = false }: { items: Todo[]; live?: boolean }) {
  return (
    <ul className="rc-todo-list">
      {items.map((t, i) => (
        <li key={i} className={`rc-todo${t.status === "completed" ? " done" : t.status === "in_progress" ? " now" : ""}`}>
          <span className="rc-todo-mark">
            {t.status === "completed" ? (
              <CheckmarkCircleFilled />
            ) : t.status === "in_progress" && live ? (
              <Spinner size="extra-tiny" />
            ) : (
              <CircleRegular />
            )}
          </span>
          <span className="rc-todo-text">{t.content}</span>
        </li>
      ))}
    </ul>
  );
}

/** The agent's to-do list, pinned over the thread while it has open items. On a phone it folds to the current item. */
export function TodoList({ items, running }: { items: Todo[]; running: boolean }) {
  const narrow = useMediaQuery("(max-width: 640px)");
  const [choice, setChoice] = useState<boolean | null>(null);
  const open = choice ?? !narrow;
  const done = items.filter((t) => t.status === "completed").length;
  const current = items.find((t) => t.status === "in_progress") ?? items.find((t) => t.status === "pending");

  return (
    <div className="rc-todos">
      <button className="rc-todos-head" onClick={() => setChoice(!open)} aria-expanded={open}>
        <TaskListLtrRegular className="rc-todos-icon" />
        <span className="rc-todos-title">{open || !current ? "To-do list" : current.content}</span>
        <span className="rc-todos-count">
          {done} of {items.length} done
        </span>
        <ChevronRightRegular className={open ? "chev open" : "chev"} />
      </button>
      {open && <TodoItems items={items} live={running} />}
    </div>
  );
}
