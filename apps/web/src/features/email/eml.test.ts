import { expect, test } from "vitest";
import { htmlFromEml } from "./eml";

const eml = (type: string, encoding: string, body: string) =>
  `From: A <a@x.test>\r\nSubject: Hi\r\nMime-Version: 1.0\r\nContent-Type: multipart/mixed;\r\n boundary="out"\r\n\r\n--out\r\nContent-Type: multipart/alternative; boundary=in\r\n\r\n--in\r\nContent-Type: text/plain\r\n\r\nplain words\r\n--in\r\nContent-Type: ${type}\r\nContent-Transfer-Encoding: ${encoding}\r\n\r\n${body}\r\n--in--\r\n--out--\r\n`;

test("the HTML is found inside a saved email and decoded", () => {
  const qp = eml(
    'text/html; charset="utf-8"',
    "quoted-printable",
    '<p style=3D"color:red">Caf=C3=A9 =E2=80=93 a long li=\r\nne</p>',
  );
  expect(htmlFromEml(qp)).toBe('<p style="color:red">Café – a long line</p>');
  const b64 = eml("text/html", "base64", "PGI+SGVsbG8g\r\n4oK5PC9iPg==");
  expect(htmlFromEml(b64)).toBe("<b>Hello ₹</b>");
  expect(htmlFromEml(qp.replaceAll("\r\n", "\n"))).toContain("Café");
});

test("an email without HTML gives nothing", () => {
  expect(htmlFromEml(eml("text/plain", "7bit", "words"))).toBeNull();
  expect(htmlFromEml("no headers here")).toBeNull();
});
