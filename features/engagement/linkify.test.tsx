import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { UntrustedText } from "./components/untrusted-text";
import { LINK_REL, linkify, splitLinks, toSafeHref, trimUrlCandidate } from "./linkify";

const links = (text: string) =>
  splitLinks(text).flatMap((segment) => (segment.type === "link" ? [segment.href] : []));

const joined = (text: string) =>
  splitLinks(text)
    .map((segment) => segment.value)
    .join("");

describe("splitLinks", () => {
  it("links http and https URLs inside mixed text and keeps the rest as text", () => {
    expect(splitLinks("See https://example.com/menu and http://example.org now")).toEqual([
      { type: "text", value: "See " },
      { type: "link", value: "https://example.com/menu", href: "https://example.com/menu" },
      { type: "text", value: " and " },
      { type: "link", value: "http://example.org", href: "http://example.org/" },
      { type: "text", value: " now" },
    ]);
  });

  it.each([
    "javascript:alert(1)",
    "JaVaScRiPt:alert(document.cookie)",
    "data:text/html,<script>alert(1)</script>",
    "data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==",
    "vbscript:msgbox(1)",
    "file:///etc/passwd",
    "ftp://example.com/file",
    "mailto:someone@example.com",
    "//example.com/protocol-relative",
    "www.example.com",
  ])("never links %s", (text) => {
    expect(links(text)).toEqual([]);
    expect(splitLinks(`click ${text} here`)).toEqual([{ type: "text", value: `click ${text} here` }]);
  });

  it("does not link a dangerous scheme that hides an http URL later in the string", () => {
    const text = "javascript:location='https://evil.test'";
    // The inner http(s) URL is an ordinary link; the javascript: part stays text.
    expect(splitLinks(text)[0]).toEqual({ type: "text", value: "javascript:location='" });
    expect(links(text)).toEqual(["https://evil.test/"]);
  });

  it("does not link a URL that carries a user name or password", () => {
    expect(links("https://bank.example.com@evil.test/login")).toEqual([]);
    expect(links("https://user:pass@example.com")).toEqual([]);
  });

  it.each([
    ["Visit https://example.com.", "https://example.com/"],
    ["Is it https://example.com/a?", "https://example.com/a"],
    ["Wow https://example.com/a!", "https://example.com/a"],
    ["First https://example.com/a, then more", "https://example.com/a"],
    ["https://example.com/a; https://example.com/b:", "https://example.com/a"],
    ["(see https://example.com/a)", "https://example.com/a"],
    ["[https://example.com/a]", "https://example.com/a"],
    ['"https://example.com/a"', "https://example.com/a"],
    ["https://example.com/a...", "https://example.com/a"],
  ])("leaves trailing punctuation out of the link: %s", (text, href) => {
    expect(links(text)[0]).toBe(href);
    expect(joined(text)).toBe(text);
  });

  it("keeps a closing bracket that belongs to the URL", () => {
    expect(links("https://en.wikipedia.org/wiki/Bread_(food)")).toEqual(["https://en.wikipedia.org/wiki/Bread_(food)"]);
    expect(links("(https://en.wikipedia.org/wiki/Bread_(food))")).toEqual([
      "https://en.wikipedia.org/wiki/Bread_(food)",
    ]);
  });

  it("keeps query strings and fragments", () => {
    expect(links("https://example.com/p?a=1&b=2#top")).toEqual(["https://example.com/p?a=1&b=2#top"]);
  });

  it("stops a URL at markup characters and never emits them inside a link", () => {
    const text = 'https://example.com/"onmouseover="alert(1) <img src=x onerror=alert(1)>';
    expect(links(text)).toEqual(["https://example.com/"]);
    expect(joined(text)).toBe(text);
  });

  it("does not link a scheme glued to another word", () => {
    expect(links("xhttps://example.com")).toEqual([]);
  });

  it("returns the input unchanged when there is nothing to link, including the empty string", () => {
    expect(splitLinks("")).toEqual([]);
    expect(splitLinks("just words\nand a second line")).toEqual([
      { type: "text", value: "just words\nand a second line" },
    ]);
  });
});

describe("toSafeHref and trimUrlCandidate", () => {
  it("accepts only absolute http(s) URLs", () => {
    expect(toSafeHref("https://example.com/a b")).toBe("https://example.com/a%20b");
    expect(toSafeHref("javascript:alert(1)")).toBeNull();
    expect(toSafeHref("data:image/png;base64,AAAA")).toBeNull();
    expect(toSafeHref("/relative")).toBeNull();
    expect(toSafeHref("")).toBeNull();
  });

  it("trims repeated punctuation", () => {
    expect(trimUrlCandidate("https://example.com/a?!.")).toBe("https://example.com/a");
  });
});

describe("linkify", () => {
  it("returns strings and anchor elements, never HTML", () => {
    const nodes = linkify('<b>bold</b> https://example.com <script>alert("x")</script>');
    expect(nodes).toHaveLength(3);
    expect(nodes[0]).toBe("<b>bold</b> ");
    expect(typeof nodes[2]).toBe("string");
  });

  it("renders links with a safe rel and target, and markup as visible text", () => {
    const { container } = render(
      <UntrustedText text={'Hi <img src=x onerror="alert(1)"> see https://example.com/a. javascript:alert(1)'} />,
    );

    const link = screen.getByRole("link", { name: "https://example.com/a" });
    expect(link).toHaveAttribute("href", "https://example.com/a");
    expect(link).toHaveAttribute("rel", "noopener noreferrer nofollow");
    expect(link).toHaveAttribute("target", "_blank");
    expect(LINK_REL).toBe("noopener noreferrer nofollow");

    expect(screen.getAllByRole("link")).toHaveLength(1);
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("script")).toBeNull();
    expect(container.textContent).toContain('<img src=x onerror="alert(1)">');
    expect(container.textContent).toContain("javascript:alert(1)");
  });
});
