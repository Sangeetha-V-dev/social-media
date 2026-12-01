import { describe, expect, it } from "vitest";

import { notificationEmail } from "./templates";

describe("notificationEmail", () => {
  it("escapes untrusted text in the HTML part and keeps the subject on one line", () => {
    const message = notificationEmail({
      to: "owner@example.test",
      appName: "SocialFlow AI",
      // An account name comes from a platform and is untrusted.
      title: 'Facebook <img src=x onerror="alert(1)">\r\nBcc: evil@example.test needs to be reconnected',
      body: "Posts are <b>paused</b> & waiting.",
      actionUrl: "https://app.example/w/acme/accounts",
    });

    expect(message.to).toBe("owner@example.test");
    expect(message.subject).not.toMatch(/[\r\n]/);
    expect(message.subject.startsWith("SocialFlow AI: Facebook")).toBe(true);
    expect(message.html).not.toContain("<img");
    expect(message.html).not.toContain("<b>");
    expect(message.html).toContain("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;");
    expect(message.html).toContain("Posts are &lt;b&gt;paused&lt;/b&gt; &amp; waiting.");
    expect(message.html).toContain('<a href="https://app.example/w/acme/accounts">');
    expect(message.text).toContain("https://app.example/w/acme/accounts");
    expect(message.text).toContain("Settings, under Notifications");
  });

  it("leaves out the body and the link when there are none", () => {
    const message = notificationEmail({ to: "a@example.test", appName: "App", title: "Hello", body: null, actionUrl: null });
    expect(message.html).not.toContain("<a ");
    expect(message.text.split("\n")[0]).toBe("Hello");
    expect(message.text).not.toContain("Open in");
  });
});
