import { describe, expect, test } from "bun:test";
import {
  defaultHtml,
  designProblems,
  EMAIL_EVENTS,
  type EmailTemplate,
  emailEvent,
  htmlProblem,
  inkOn,
  placesFor,
  placesIn,
  renderEmail,
  sampleValues,
  standardDesign,
  templateProblems,
} from "./email";

const design = standardDesign(true);
const assigned = emailEvent("task_assigned")!.template;
const draw = (template: Partial<EmailTemplate>, values = {}, over = {}) =>
  renderEmail({
    template: { ...assigned, ...template },
    design: { ...design, ...over },
    values: { first_name: "Asha", company_name: "Acme", link: "https://x.test/t/1", ...values },
    logo: "cid:logo",
  });

describe("every standard email", () => {
  for (const e of EMAIL_EVENTS)
    test(e.kind, () => {
      expect(templateProblems(e.template)).toEqual({});
      const words = Object.values(e.template).join(" ");
      // Only what it really has, or people would see gaps.
      for (const p of placesIn(words)) expect(placesFor(e) as string[]).toContain(p);
      const out = renderEmail({
        template: e.template,
        design,
        values: sampleValues(e, "Acme"),
        logo: "cid:logo",
      });
      for (const part of [out.subject, out.html, out.text]) expect(part).not.toContain("{{");
      expect(out.subject.length).toBeGreaterThan(3);
      expect(out.text).toContain("Hello Asha!");
    });

  test("there is one of each kind, and a case email never shows what was typed about it", () => {
    expect(new Set(EMAIL_EVENTS.map((e) => e.kind)).size).toBe(EMAIL_EVENTS.length);
    for (const e of EMAIL_EVENTS.filter((x) => x.group === "Cases"))
      expect(placesFor(e)).not.toContain("details");
  });
});

describe("drawing", () => {
  test("what people typed is escaped, and never filled in twice", () => {
    const out = draw({}, { item: `<img src=x onerror="alert(1)"> {{link}}`, actor_name: "A & <b>B</b>" });
    expect(out.html).not.toContain("<img src=x");
    expect(out.html).toContain("&lt;img src=x onerror=&quot;alert(1)&quot;&gt; {{link}}");
    expect(out.html).toContain("A &amp; &lt;b&gt;B&lt;/b&gt;");
  });

  test("a subject is one line", () => {
    expect(draw({}, { item: "Pay\r\nBcc: someone@else.test" }).subject).toBe(
      "New task: Pay Bcc: someone@else.test",
    );
  });

  test("a line with nothing to say is left out, and bold is drawn", () => {
    const out = draw({}, { item: "Report", actor_name: "Ravi", due_date: "1 January 2027" });
    expect(out.html).toContain("Due: <strong>1 January 2027</strong>");
    expect(out.html).not.toContain("Project:");
    expect(out.text).not.toContain("Priority:");
    expect(out.text).toContain("Due: 1 January 2027");
  });

  test("no button without words for it or a link", () => {
    expect(draw({}).html).toContain('href="https://x.test/t/1"');
    expect(draw({ button: "" }).html).not.toContain("x.test/t/1");
    expect(draw({}, { link: "" }).html).not.toContain("Open the task");
  });

  test("without a logo the company's name stands there; switched off, nothing does", () => {
    const bare = renderEmail({
      template: assigned,
      design,
      values: { company_name: "Bright & Co" },
      logo: null,
    });
    expect(bare.html).toContain("Bright &amp; Co</span>");
    expect(draw({}, {}, { logo: false }).html).not.toContain("cid:logo");
  });

  test("own HTML, for the company or for one email", () => {
    const html = "<h1>{{ITEM}}</h1>{{intro}}<a href='{{link}}'>Go</a>";
    expect(draw({}, { item: "A&B" }, { mode: "html", html }).html).toStartWith("<h1>A&amp;B</h1><p");
    expect(draw({ html: "<i>{{item}}</i>" }, { item: "X" }, { mode: "html", html }).html).toBe("<i>X</i>");
    // The default design is itself valid HTML to start from.
    expect(htmlProblem(defaultHtml(design))).toBeNull();
  });

  test("the button has a colour of its own", () => {
    const out = draw({}, { item: "X" }, { accent: "#111111", band: "#222222", buttonColour: "#ffe08a" });
    expect(out.html).toContain('<td bgcolor="#ffe08a"');
    expect(out.html.match(/#ffe08a/g)).toHaveLength(1);
    expect(out.html).toContain("color:#16233a;text-decoration:none");
  });

  test("button words read on any colour", () => {
    expect([inkOn("#272e54"), inkOn("#ffe08a"), inkOn("#e31e23")]).toEqual(["#ffffff", "#16233a", "#ffffff"]);
  });
});

describe("what can be saved", () => {
  test("unknown placeholders are named", () => {
    expect(templateProblems({ ...assigned, subject: "{{taks}}" }).subject).toContain("{{taks}}");
    expect(templateProblems({ ...assigned, subject: " " }).subject).toBeDefined();
    // Blocks belong in a design, not in the words.
    expect(templateProblems({ ...assigned, intro: "{{logo}}" }).intro).toContain("{{logo}}");
  });

  test("HTML with scripts, forms or no message is refused", () => {
    for (const bad of [
      "",
      "<p>Hello</p>",
      "{{intro}}<script>1</script>",
      "{{intro}}<img src=x onerror=alert(1)>",
      "{{intro}}<a href='javascript:x'>",
      "{{intro}}<form action=x>",
      "{{intro}}{{nope}}",
      `{{intro}}${"x".repeat(100_001)}`,
    ])
      expect([bad.slice(0, 40), htmlProblem(bad)]).not.toEqual([bad.slice(0, 40), null]);
    expect(htmlProblem('<meta http-equiv="X-UA-Compatible" content="IE=edge">{{ intro }}')).toBeNull();
  });

  test("a design's colours and sizes", () => {
    expect(designProblems(design)).toEqual({});
    expect(designProblems(standardDesign())).toEqual({});
    const wrong = designProblems({ ...design, accent: "red;}", logoWidth: 9000, footer: "{{link}}" });
    expect(Object.keys(wrong).sort()).toEqual(["accent", "footer", "logoWidth"]);
  });

  test("the small print: year, address on a map and privacy link, each only when there is one", () => {
    const out = draw({}, { year: "2026" }, { address: "1 Main Road, A&B", privacyUrl: "www.acme.test/p" });
    expect(out.html).toContain("© 2026 Acme");
    expect(out.html).toContain("query=1%20Main%20Road%2C%20A%26B");
    expect(out.html).toContain('href="https://www.acme.test/p"');
    expect(out.text).toContain("1 Main Road, A&B\nPrivacy Policy: https://www.acme.test/p");
    const bare = draw({}, {}, { address: "", privacyUrl: "", copyright: "" });
    expect(bare.html).not.toMatch(/Privacy|maps/);
    for (const bad of ["javascript:alert(1)", "not a link", 'https://x.test/"onclick="'])
      expect(designProblems({ ...design, privacyUrl: bad }).privacyUrl).toBeDefined();
  });

  test("corners are square unless asked for", () => {
    expect(draw({}).html).not.toContain("border-radius");
    expect(draw({}, {}, { rounded: true }).html).toContain("border-radius");
  });

  test("only the first company's own design has its colours and name", () => {
    expect(JSON.stringify(standardDesign())).not.toMatch(/e31e23|272e54|quantumloop|Sangamitra/i);
  });
});
