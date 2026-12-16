// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { IncomingScreen } from "../IncomingScreen";

const peer = { name: "Mette", avatar: null };

function setup(media: "audio" | "video") {
  const answer = vi.fn();
  const decline = vi.fn();
  render(<IncomingScreen media={media} peer={peer} answer={answer} decline={decline} />);
  return { answer, decline };
}

describe("IncomingScreen", () => {
  it("audio call shows Afvis and Besvar only", () => {
    const { answer, decline } = setup("audio");
    expect(screen.getByText("Mette")).toBeTruthy();
    expect(screen.getByText("Taleopkald…")).toBeTruthy();
    expect(screen.getAllByRole("button").map((b) => b.getAttribute("aria-label"))).toEqual(["Afvis", "Besvar"]);
    fireEvent.click(screen.getByRole("button", { name: "Besvar" }));
    expect(answer).toHaveBeenCalledWith(false);
    fireEvent.click(screen.getByRole("button", { name: "Afvis" }));
    expect(decline).toHaveBeenCalled();
  });

  it("video call adds Besvar uden video, which answers without video", () => {
    const { answer } = setup("video");
    expect(screen.getByText("Videoopkald…")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Besvar uden video" }));
    expect(answer).toHaveBeenLastCalledWith(false);
    fireEvent.click(screen.getByRole("button", { name: "Besvar" }));
    expect(answer).toHaveBeenLastCalledWith(true);
  });
});
