"use client";

import { CodeBlockRegular, GlobeRegular, ImageSparkleRegular } from "@fluentui/react-icons";
import { useChat } from "@/lib/chat";
import { useSettings } from "@/lib/settings";
import { useUi } from "@/lib/ui";
import { Composer } from "./Composer";

type SearchMode = ReturnType<typeof useSettings.getState>["searchMode"];
/** The search setting the "Search the web" chip replaced, to put back when it's turned off (off stays off). */
let searchBefore: SearchMode = "auto";

/**
 * A new chat, as the iPhone app shows it: the mark and "Hi John" in the flame gradient, set left like a page's
 * first line, quick starts that switch on a real mode, and the composer. Ember dots glow behind it.
 */
export function EmptyState() {
  const activeId = useChat((s) => s.activeId);
  const name = useSettings((s) => s.displayName);
  const searchMode = useSettings((s) => s.searchMode);
  const update = useSettings((s) => s.update);
  const imageMode = useUi((u) => u.imageMode);
  const setImageMode = useUi((u) => u.setImageMode);
  const first = name?.trim().split(/\s+/)[0];

  return (
    <div className="home">
      <div className="home-glow" aria-hidden="true" />
      <div className="home-inner">
        <div className="home-greeting">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/brand/mark.svg" alt="" className="home-mark" />
          <h1>
            <span className="home-hi">{first ? `Hi ${first}` : "Hi there"}</span>
            <span className="home-ask">What should we work on?</span>
          </h1>
        </div>
        <div className="home-bottom">
          <div className="home-starts" role="group" aria-label="Quick starts">
            <button className="start-chip" aria-pressed={imageMode} onClick={() => setImageMode(!imageMode)}>
              <ImageSparkleRegular />
              Create an image
            </button>
            <button
              className="start-chip"
              aria-pressed={searchMode === "always"}
              title={searchMode === "always" ? "Every message searches the web. Click to go back to your usual setting." : "Search the web for every message"}
              onClick={() => {
                if (searchMode === "always") {
                  update({ searchMode: searchBefore === "always" ? "auto" : searchBefore });
                } else {
                  searchBefore = searchMode;
                  update({ searchMode: "always" });
                }
              }}
            >
              <GlobeRegular />
              Search the web
            </button>
            {/* A full page load, so Cloudflare Access can ask for its sign-in on the way in (as the sidebar's link does). */}
            {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
            <a className="start-chip" href="/code">
              <CodeBlockRegular />
              Write code
            </a>
          </div>
          <Composer key={activeId ?? "new"} />
        </div>
      </div>
    </div>
  );
}
