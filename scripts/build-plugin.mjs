// Builds the ChatGPT plugin package (a ZIP) from plugin/. No dependencies.
//   npm run plugin -- --publisher "Name as verified with OpenAI" [--video https://…]
// The publisher must match the identity verified in OpenAI's dashboard, so it isn't stored in the repo.
// Format: https://developers.openai.com/plugins/deploy/submission
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { crc32, deflateRawSync } from "node:zlib";

const root = new URL("../plugin/", import.meta.url);
const read = (name) => readFileSync(new URL(name, root));

/** A minimal ZIP writer: deflated files, then the central directory. */
function zipFiles(files) {
  const parts = [];
  const central = [];
  let offset = 0;
  for (const [name, data] of files) {
    const path = Buffer.from(name);
    const body = deflateRawSync(data);
    const common = Buffer.alloc(26);
    common.writeUInt16LE(20, 0); // version needed
    common.writeUInt16LE(0x0800, 2); // UTF-8 names
    common.writeUInt16LE(8, 4); // deflate
    common.writeUInt16LE(0, 6); // time
    common.writeUInt16LE(0x21, 8); // date: 1980-01-01, so builds are reproducible
    common.writeUInt32LE(crc32(data), 10);
    common.writeUInt32LE(body.length, 14);
    common.writeUInt32LE(data.length, 18);
    common.writeUInt16LE(path.length, 22);
    parts.push(Buffer.from("PK\x03\x04", "latin1"), common, path, body);

    const tail = Buffer.alloc(14);
    tail.writeUInt32LE(offset, 10);
    central.push(Buffer.from("PK\x01\x02\x14\x00", "latin1"), common, tail, path);
    offset += 30 + path.length + body.length;
  }
  const dir = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.write("PK\x05\x06", 0, "latin1");
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(dir.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, dir, end]);
}

export function buildPlugin({ publisher, video }) {
  if (!publisher) throw new Error('Give the publisher name: npm run plugin -- --publisher "Your Name"');
  const manifest = JSON.parse(read("plugin.json").toString("utf8"));
  const ext = manifest.extensions["com.openai"];
  manifest.author.name = publisher;
  ext.interface.developerName = publisher;
  if (video) ext.review.demo_recording_url = video;
  const mcp = JSON.parse(read("mcp.json").toString("utf8"));
  const json = (v) => Buffer.from(`${JSON.stringify(v, null, 2)}\n`);
  const zip = zipFiles([
    ["plugin.json", json(manifest)],
    ["mcp.json", json(mcp)],
    ["assets/icon.png", read("assets/icon.png")],
  ]);
  return { manifest, mcp, zip };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const arg = (name) => {
    const i = process.argv.indexOf(`--${name}`);
    return i > 0 ? process.argv[i + 1] : undefined;
  };
  try {
    const { zip, manifest } = buildPlugin({ publisher: arg("publisher"), video: arg("video") });
    mkdirSync(new URL("../dist/", import.meta.url), { recursive: true });
    const out = new URL("../dist/relay-chatgpt-plugin.zip", import.meta.url);
    writeFileSync(out, zip);
    console.log(`Wrote dist/relay-chatgpt-plugin.zip (version ${manifest.version}, ${zip.length} bytes).`);
    if (!arg("video")) console.log("No --video yet: OpenAI needs a walkthrough link before you can submit for review.");
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
}
