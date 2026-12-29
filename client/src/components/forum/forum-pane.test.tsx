// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import type { Channel, ForumPostListResponse } from "@pqp/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "@/lib/i18n";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ApiError } from "@/lib/api";
import { SELF_HEAL_DELAYS_MS } from "@/hooks/use-history-self-heal";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const api = vi.hoisted(() => ({ posts: vi.fn(), post: vi.fn() }));
vi.mock("@/lib/forum-api", async (load) => ({
  ...(await load<typeof import("@/lib/forum-api")>()),
  fetchForumPosts: api.posts,
  fetchForumPost: api.post,
}));
vi.mock("./forum-post-view", () => ({
  ForumPostView: ({ post }: { post: { title: string } }) => <div data-open-post="">{post.title}</div>,
}));

import { ForumPane } from "./forum-pane";

const FORUM = "11111111-1111-4111-8111-111111111111";
const POST = "22222222-2222-4222-8222-222222222222";
const page: ForumPostListResponse = {
  posts: [],
  pinned: [],
  viewer: [],
  nextCursor: null,
  forumPreviousReadAt: null,
  counts: null,
};
const busy = () => new ApiError(429, "Too many requests");

let root: Root;
let host: HTMLDivElement;

/** A post's address, loaded or reloaded: the pane starts with the post named. */
async function openAddress() {
  await act(async () => {
    root.render(
      <I18nProvider>
        <TooltipProvider>
          <MemoryRouter>
            <ForumPane
              channel={{ id: FORUM, name: "ajuda", type: "forum" } as unknown as Channel}
              server={{ id: "s", name: "S" }}
              viewerId="me"
              currentUser={null}
              canPost={false}
              isStaff={false}
              canManage={false}
              postController={{} as never}
              markRead={async () => null}
              routePostId={POST}
              onRoutePostChange={() => {}}
              onOpenNav={() => {}}
              mentionCandidates={[]}
              blockedAuthorIds={new Set()}
              showLinkEmbeds={false}
            />
          </MemoryRouter>
        </TooltipProvider>
      </I18nProvider>,
    );
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
}
const text = () => host.textContent ?? "";
const opened = () => host.querySelector("[data-open-post]")?.textContent ?? null;
const button = (label: string) =>
  [...host.querySelectorAll("button")].filter((one) => one.textContent === label).at(-1);

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.setItem("pqp:locale", "en");
  api.posts.mockReset();
  api.post.mockReset();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
});

describe("a post's address", () => {
  it.each([
    ["the server is asked too often", busy],
    ["the connection drops", () => new TypeError("Failed to fetch")],
    ["the server is down", () => new ApiError(503, "database_unavailable")],
  ])("never says the post is gone when %s, and opens it by itself", async (_name, failure) => {
    api.posts.mockRejectedValue(failure());
    api.post.mockRejectedValue(failure());
    await openAddress();
    expect(text()).toContain("Couldn't open this post.");
    expect(text()).not.toContain("It may have been deleted");
    expect(button("Try again")).toBeDefined();

    api.posts.mockResolvedValue(page);
    api.post.mockResolvedValue({ post: { id: POST, forumId: FORUM, title: "Meu post" } });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SELF_HEAL_DELAYS_MS[0]! * 2);
    });
    expect(opened()).toBe("Meu post");
    expect(text()).not.toContain("Couldn't");
  });

  it("opens it on Try again", async () => {
    api.posts.mockResolvedValue(page);
    api.post.mockRejectedValueOnce(busy());
    api.post.mockResolvedValue({ post: { id: POST, forumId: FORUM, title: "Meu post" } });
    await openAddress();
    await act(async () => {
      button("Try again")!.click();
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(opened()).toBe("Meu post");
  });

  it.each([404, 403])("says it may be gone on a %s, and does not ask again", async (status) => {
    api.posts.mockResolvedValue(page);
    api.post.mockRejectedValue(new ApiError(status, "no"));
    await openAddress();
    expect(text()).toContain("It may have been deleted");
    expect(button("Try again")).toBeUndefined();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300_000);
    });
    expect(api.post).toHaveBeenCalledTimes(1);
  });

  it("says it may be gone once a later try finds it gone", async () => {
    api.posts.mockResolvedValue(page);
    api.post.mockRejectedValueOnce(busy());
    api.post.mockRejectedValue(new ApiError(404, "no"));
    await openAddress();
    expect(text()).not.toContain("It may have been deleted");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SELF_HEAL_DELAYS_MS[0]! * 2);
    });
    expect(text()).toContain("It may have been deleted");
  });
});
