import { describe, expect, it } from "vitest";
import { isNo, isYes, countWords, dedupeSegment, isSessionReport, isStopListening, needsConfirm, speakable, splitWake } from "./voice";

describe("voice helpers", () => {
  it("finds the wake word before or after the command", () => {
    expect(splitWake("Pixi, latest AI news ki report bana do")).toEqual({ woke: true, command: "latest AI news ki report bana do" });
    expect(splitWake("report banao pixi")).toEqual({ woke: true, command: "report banao" });
    expect(splitWake("पिक्सी रिपोर्ट बनाओ").command).toBe("रिपोर्ट बनाओ");
    expect(splitWake("hum kal milte hain").woke).toBe(false);
  });
  it("separates a session report from a news report", () => {
    expect(isSessionReport("meri baaton ki report banao")).toBe(true);
    expect(isSessionReport("ab tak ka summary do")).toBe(true);
    expect(isSessionReport("aaj ki AI news ki report banao")).toBe(false);
    expect(isSessionReport("files page kholo")).toBe(false);
  });
  it("understands stop listening", () => {
    expect(isStopListening("sunna band karo")).toBe(true);
    expect(isStopListening("mic band")).toBe(true);
    expect(isStopListening("report banao")).toBe(false);
  });
  it("only destructive wording needs a tap before a task starts (sends are approved on a card instead)", () => {
    expect(needsConfirm("delete all my files")).toBe(true);
    expect(needsConfirm("send an email to Rahul")).toBe(false);
    expect(needsConfirm("latest AI news report")).toBe(false);
  });
  it("removes repeated text", () => {
    expect(dedupeSegment("hello world today", "hello world today")).toBe("");
    expect(dedupeSegment("hello world today", "hello world today we plan")).toBe("we plan");
    expect(dedupeSegment("abc", "new sentence")).toBe("new sentence");
  });
  it("makes results speakable", () => {
    expect(speakable("# Title\n**Bold** see [site](https://x.com/a) and https://y.com now")).toBe("Title Bold see site and now");
    expect(speakable("word ".repeat(200)).length).toBeLessThan(400);
    expect(countWords("a b  c")).toBe(3);
  });
  it("understands yes / no to an approval question", () => {
    expect(isYes("haan bhej do")).toBe(true);
    expect(isYes("हाँ भेज दो")).toBe(true);
    expect(isYes("yes")).toBe(true);
    expect(isNo("nahi")).toBe(true);
    expect(isNo("नहीं, मत भेजो")).toBe(true);
    expect(isYes("ok ab mujhe kal ki meeting ke baare me ek lamba report banao please")).toBe(false);
    expect(isYes("hello")).toBe(false);
  });
});

import { isStopNow } from "./voice";
describe("isStopNow", () => {
  it("catches short stop words in English, Hinglish and Hindi", () => {
    for (const t of ["stop", "Stop!", "pixi stop", "ruk", "ruko", "ruk jao", "chup", "bas karo", "बस करो", "रुको", "cancel", "band karo"]) expect(isStopNow(t), t).toBe(true);
  });
  it("does not fire inside real sentences", () => {
    for (const t of ["stop the video upload at 5 minutes", "bas ek minute rukna aur mail padh", "bus stop kahan hai", "mera task cancel kar do aur naya banao"]) expect(isStopNow(t), t).toBe(false);
  });
});
