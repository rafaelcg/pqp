// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JamStudio } from "@/hooks/use-jam-studio";
import { RecordModeChoice } from "./jam-studio-parts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

function mount(studio: Partial<JamStudio>, onChoseVideo = vi.fn()) {
  const setWantsVideo = vi.fn();
  act(() => root.render(<RecordModeChoice studio={{ wantsVideo: false, cameraError: false, setWantsVideo, ...studio } as JamStudio} onChoseVideo={onChoseVideo} />));
  return { setWantsVideo, onChoseVideo };
}

const radio = (name: string) => [...host.querySelectorAll<HTMLElement>('[role="radio"]')].find((one) => one.textContent === name)!;

describe("audio only, or audio and video, before recording", () => {
  it("is two options in a radio group, audio only by default", () => {
    mount({});
    expect(host.querySelector('[role="radiogroup"]')?.getAttribute("aria-label")).toBe("How do you want to record?");
    expect(host.querySelectorAll('[role="radio"]')).toHaveLength(2);
    expect(radio("Audio only").getAttribute("aria-checked")).toBe("true");
    expect(radio("Audio and video").getAttribute("aria-checked")).toBe("false");
  });

  it("says the camera stays off, and why it is asked for, while audio is picked", () => {
    mount({});
    expect(host.textContent).toContain("The camera stays off. It is only asked for if you pick video.");
  });

  it("picking video turns the camera on through the studio and counts the choice once", () => {
    const { setWantsVideo, onChoseVideo } = mount({});
    act(() => radio("Audio and video").click());
    expect(setWantsVideo).toHaveBeenCalledWith(true);
    expect(onChoseVideo).toHaveBeenCalledTimes(1);
  });

  it("picking audio again turns the camera off and counts nothing", () => {
    const { setWantsVideo, onChoseVideo } = mount({ wantsVideo: true });
    expect(radio("Audio and video").getAttribute("aria-checked")).toBe("true");
    expect(host.textContent).toContain("We ask for the camera now");
    act(() => radio("Audio only").click());
    expect(setWantsVideo).toHaveBeenCalledWith(false);
    expect(onChoseVideo).not.toHaveBeenCalled();
  });

  it("says so when the camera could not be opened (the studio has put the choice back on audio)", () => {
    mount({ cameraError: true });
    expect(host.querySelector('[role="status"]')?.textContent).toBe("Could not open the camera. Recording sound only.");
  });
});
