/* ============================================================
   Notion → content/notion/

   Notion 데이터베이스의 글을 내려받아 마크다운으로 저장합니다.
   빌드는 그 마크다운을 읽어 사이트를 만듭니다.

   방향은 **한 방향**입니다. Notion 이 진실의 원천이고, 이 폴더는
   그 사본입니다. 여기서 고친 것은 다음 동기화에 덮입니다.
   손으로 관리하고 싶은 글은 content/writing/ 으로 옮기면 됩니다
   (그 폴더는 이 스크립트가 건드리지 않습니다).

   읽기 전용입니다. Notion 에 아무것도 쓰지 않습니다. 통합에 업데이트
   권한을 주지 않았으므로, 이 코드에 버그가 있어도 Notion 을 망칠 수
   없습니다.

   실행
     NOTION_TOKEN=... NOTION_DATA_SOURCE_ID=... node build/notion-sync.mjs
     ... --dry-run     파일을 쓰지 않고 무엇을 할지만 보여줍니다

   필요한 DB 속성 (없으면 무엇이 없는지 알려줍니다)
     이름   제목        글 제목
     발행   체크박스     켜야 사이트에 나갑니다
     날짜   날짜        발행일
     태그   다중 선택    태그
     요약   텍스트      목록 설명
     Slug   텍스트      주소. 비우면 page1, page2 … 를 붙입니다
   ============================================================ */

import { readdir, readFile, writeFile, mkdir, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { loadMap, saveMap, resolveSlug, normalizeSlug } from "./slugs.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = path.join(ROOT, "content", "notion");
const SLUG_MAP = path.join(ROOT, "content", "slug-map.json");

const TOKEN = process.env.NOTION_TOKEN || "";
const SOURCE = process.env.NOTION_DATA_SOURCE_ID || "";
/* TIL 데이터베이스. 비어 있으면 TIL 은 건너뛰고 글만 받습니다. */
const TIL_SOURCE = process.env.NOTION_TIL_DATA_SOURCE_ID || "";
const TIL_OUT = path.join(ROOT, "content", "til.json");
/* TIL 페이지 안에 쓴 그림이 들어갑니다. 한 줄 제목과 별개입니다. */
const TIL_ASSETS = path.join(ROOT, "content", "til");
const DRY = process.argv.includes("--dry-run");

const API = "https://api.notion.com/v1";

/* 버전을 2025-09-03 로 둡니다.
   이 버전에서 "데이터베이스"와 "데이터 소스"가 분리됐고, /data_sources/…/query
   가 생겼습니다. 그 전 버전(2022-06-28)으로 부르면 invalid_request_url 이
   납니다. 실제로 그 오류를 냈습니다.

   마크다운 엔드포인트는 걱정하지 않아도 됩니다. 공식 문서에 "새 엔드포인트
   같은 추가적 변경은 모든 버전에 동시에 적용된다"고 되어 있습니다. */
const VERSION = "2025-09-03";

const say = (...a) => console.log(...a);
const die = (msg) => {
  console.error("\n" + msg + "\n");
  process.exit(1);
};

/* 속성 이름은 한국어와 영어를 모두 받습니다. Notion 에서 어느 쪽으로
   만드셨든 동작하게 하려는 것입니다. */
const FIELD = {
  published: ["발행", "Published", "공개"],
  date: ["날짜", "Date", "발행일"],
  tags: ["태그", "Tags"],
  summary: ["요약", "Summary", "설명", "Description"],
  slug: ["Slug", "슬러그", "주소"],
};

function pick(props, names) {
  for (const n of names) if (props[n]) return props[n];
  return null;
}

/* Notion 속성 값에서 우리가 쓸 형태만 꺼냅니다. */
const readTitle = (p) =>
  (p?.title || []).map((t) => t.plain_text).join("").trim();
const readText = (p) =>
  (p?.rich_text || []).map((t) => t.plain_text).join("").trim();
const readCheck = (p) => p?.checkbox === true;
const readDate = (p) => (p?.date?.start ? String(p.date.start).slice(0, 10) : null);
const readTags = (p) => {
  if (p?.multi_select) return p.multi_select.map((o) => o.name);
  if (p?.select?.name) return [p.select.name];
  return [];
};

/* ── 일시적인 실패 ─────────────────────────────────────
   Notion 이 잠깐 바쁘거나(429) 서버 쪽 오류(5xx)이거나 연결이 끊긴
   경우는 우리가 고칠 것이 없습니다. 몇 번 다시 시도하고, 그래도 안 되면
   이번 실행만 건너뜁니다. 5분 뒤 다음 실행이 다시 받습니다.

   건너뛸 때는 종료 코드 75 로 끝냅니다. 워크플로가 이 코드를 보고
   받다 만 파일을 되돌린 뒤 **성공으로** 끝냅니다. 그래서 실패 메일이
   가지 않습니다. (토큰이 틀렸거나 DB 연결이 끊긴 것처럼 사람이 고쳐야
   하는 실패는 지금처럼 실패로 끝나 메일이 갑니다.) */
export const EXIT_TRANSIENT = 75;

function skipThisRun(why) {
  console.log(`::warning::${why} 이번 동기화는 건너뜁니다. 다음 실행(5분 뒤)에 다시 받습니다.`);
  process.exit(EXIT_TRANSIENT);
}

const isTransient = (status) => status === 429 || (status >= 500 && status <= 599);

async function notion(pathname, init = {}, { soft = false } = {}) {
  const WAITS = [2000, 6000]; // 처음 + 다시 두 번
  let res;
  for (let attempt = 0; ; attempt++) {
    try {
      res = await fetch(API + pathname, {
        ...init,
        headers: {
          authorization: `Bearer ${TOKEN}`,
          "notion-version": VERSION,
          "content-type": "application/json",
          ...(init.headers || {}),
        },
      });
    } catch (e) {
      // 연결 자체가 안 된 경우 (네트워크 끊김 · DNS 등)
      if (attempt < WAITS.length) { await new Promise((r) => setTimeout(r, WAITS[attempt])); continue; }
      skipThisRun(`Notion 에 연결하지 못했습니다 (${e.message}).`);
    }
    if (!isTransient(res.status)) break;
    if (attempt < WAITS.length) {
      // 429 면 Notion 이 알려 준 만큼 기다립니다.
      const after = Number(res.headers.get("retry-after")) * 1000;
      await new Promise((r) => setTimeout(r, after > 0 ? Math.min(after, 30000) : WAITS[attempt]));
      continue;
    }
    skipThisRun(`Notion 이 잠시 응답하지 않습니다 (${res.status}).`);
  }

  if (!res.ok) {
    const body = await res.text().catch(() => "");
    // soft 는 "이 실패는 예상된 것이니 호출한 쪽이 처리한다" 는 뜻입니다.
    if (soft) return { __error: true, status: res.status, body };
    if (res.status === 401) {
      die(
        "Notion 이 토큰을 거절했습니다 (401).\n" +
          "  · NOTION_TOKEN 시크릿이 최신 값인지 확인하세요.\n" +
          "  · 지난 대화에 노출된 토큰은 폐기하고 새로 발급해야 합니다.",
      );
    }
    if (res.status === 404) {
      die(
        "Notion 이 그 데이터베이스를 찾을 수 없다고 합니다 (404).\n" +
          "  토큰은 유효한데 **DB 를 통합에 연결하지 않은** 경우가 대부분입니다.\n" +
          "  DB 페이지 → 오른쪽 위 ··· → 연결 → 검색창에 통합 이름을 직접 입력.\n" +
          "  (추천 목록의 Google Drive / GitHub 풀 리케스트가 아닙니다)",
      );
    }
    die(`Notion API 오류 ${res.status}\n  ${pathname}\n  ${body.slice(0, 400)}`);
  }
  return res.json();
}

/* ── 1. 발행된 글 목록 ─────────────────────────────────── */
async function listPosts(source = SOURCE) {
  /* 주신 ID 가 "데이터 소스" 인지 "데이터베이스" 인지에 따라 엔드포인트가
     다릅니다. 어느 쪽인지 물어보는 대신 데이터 소스로 먼저 시도하고,
     아니면 데이터베이스로 넘어갑니다. 어느 쪽으로 통했는지 찍어 둡니다. */
  let endpoint = `/data_sources/${source}/query`;

  const probe = await notion(endpoint, {
    method: "POST",
    body: JSON.stringify({ page_size: 1 }),
  }, { soft: true });

  if (probe.__error) {
    const fallback = `/databases/${source}/query`;
    const probe2 = await notion(fallback, {
      method: "POST",
      body: JSON.stringify({ page_size: 1 }),
    }, { soft: true });

    if (probe2.__error) {
      die(
        `Notion 이 이 ID 로는 조회할 수 없다고 합니다.\n` +
          `  데이터 소스로 시도: ${probe.status} ${probe.body.slice(0, 160)}\n` +
          `  데이터베이스로 시도: ${probe2.status} ${probe2.body.slice(0, 160)}\n\n` +
          `  확인할 것\n` +
          `   1. ID 가 맞는지 — DB → ··· → 데이터 소스 관리 → 데이터 소스 ID 복사\n` +
          `   2. DB 를 통합에 연결했는지 — DB 페이지 → ··· → 연결 → 통합 이름 검색\n` +
          `      (추천 목록의 Google Drive / GitHub 풀 리케스트가 아닙니다)`,
      );
    }
    endpoint = fallback;
    say("  (데이터베이스 엔드포인트로 조회합니다)");
  }

  const pages = [];
  let cursor;

  do {
    const body = { page_size: 100 };
    if (cursor) body.start_cursor = cursor;

    // 필터를 API 로 걸지 않고 전부 받아 우리가 고릅니다. 속성 이름이
    // 한국어일 수도 영어일 수도 있어서, 필터를 걸면 이름이 틀렸을 때
    // 조용히 0건이 됩니다. 그건 디버깅이 어렵습니다.
    const res = await notion(endpoint, {
      method: "POST",
      body: JSON.stringify(body),
    });

    pages.push(...(res.results || []));
    cursor = res.has_more ? res.next_cursor : null;
  } while (cursor);

  return pages;
}

/* ── 2. 본문을 Notion-flavored Markdown 으로 ────────────── */
async function fetchMarkdown(pageId) {
  const res = await notion(`/pages/${pageId}/markdown`);
  const md = res.markdown ?? res.content ?? "";
  return { markdown: String(md), truncated: res.truncated === true };
}

/* ── 3. 그림 내려받기 ───────────────────────────────────
   Notion 이 주는 파일 주소는 **1시간 뒤 만료**됩니다(공식 문서).
   그대로 마크다운에 남기면 한 시간 뒤 전부 깨집니다. 받아서 커밋합니다. */

/* Notion 은 그림 주소를 두 가지로 줍니다.

     원본   https://prod-files-secure.s3.…/…?X-Amz-…
     프록시 https://www.notion.so/image/<원본을 인코딩한 것>?…&width=1420

   프록시로 오면 width 만큼 **줄인** 그림이 옵니다. 그대로 받으면 원본보다
   흐립니다. 그래서 크기 관련 매개변수를 떼고 한 번 시도합니다.
   실패하면 원래 주소로 되돌아갑니다 (서명이 걸려 있을 수도 있으니까요). */
function fullSizeUrl(url) {
  if (!/\/\/(?:www\.)?notion\.so\/image\//i.test(url)) return null;
  try {
    const u = new URL(url);
    let touched = false;
    for (const k of ["width", "w", "quality", "q"]) {
      if (u.searchParams.has(k)) { u.searchParams.delete(k); touched = true; }
    }
    return touched ? u.toString() : null;
  } catch {
    return null;
  }
}

/* 받은 그림의 실제 크기를 헤더에서 읽습니다. 의존성 없이, 화질 이야기를
   눈이 아니라 숫자로 하려는 것입니다. 못 읽으면 null 을 돌려줍니다. */
function pixelSize(buf) {
  try {
    // PNG
    if (buf.length > 24 && buf.readUInt32BE(0) === 0x89504e47) {
      return [buf.readUInt32BE(16), buf.readUInt32BE(20)];
    }
    // GIF
    if (buf.length > 10 && buf.toString("latin1", 0, 3) === "GIF") {
      return [buf.readUInt16LE(6), buf.readUInt16LE(8)];
    }
    // WebP (확장 헤더가 있는 것만)
    if (
      buf.length > 30 &&
      buf.toString("latin1", 0, 4) === "RIFF" &&
      buf.toString("latin1", 8, 12) === "WEBP" &&
      buf.toString("latin1", 12, 16) === "VP8X"
    ) {
      return [1 + buf.readUIntLE(24, 3), 1 + buf.readUIntLE(27, 3)];
    }
    // JPEG — 프레임 시작(SOF) 마커까지 따라갑니다
    if (buf.length > 4 && buf[0] === 0xff && buf[1] === 0xd8) {
      let i = 2;
      while (i + 9 < buf.length) {
        if (buf[i] !== 0xff) { i++; continue; }
        const marker = buf[i + 1];
        const isSOF =
          marker >= 0xc0 && marker <= 0xcf &&
          marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
        if (isSOF) return [buf.readUInt16BE(i + 7), buf.readUInt16BE(i + 5)];
        i += 2 + buf.readUInt16BE(i + 2);
      }
    }
  } catch {}
  return null;
}

async function downloadAssets(markdown, dir, slug) {
  const urls = [...markdown.matchAll(/!\[([^\]]*)\]\((https?:\/\/[^)\s]+)\)/g)];
  if (!urls.length) return { markdown, count: 0, failed: 0 };

  let out = markdown;
  let n = 0;
  let failed = 0;

  for (const [, alt, url] of urls) {
    // Notion 이 호스팅하는 것만 받습니다. 외부 이미지는 그대로 둡니다.
    if (!/(amazonaws\.com|notion-static\.com|notion\.so|prod-files)/i.test(url)) continue;

    try {
      /* 원본 크기로 먼저 시도하고, 안 되면 준 주소 그대로 받습니다. */
      const bigger = fullSizeUrl(url);
      let from = bigger || url;
      let res = await fetch(from);
      if (!res.ok && bigger) {
        say(`    (원본 크기 요청이 ${res.status} 라서 준 주소로 받습니다)`);
        from = url;
        res = await fetch(from);
      }
      if (!res.ok) throw new Error("HTTP " + res.status);
      const buf = Buffer.from(await res.arrayBuffer());

      // 이름은 내용 해시로 정합니다. 같은 그림이면 파일명이 같아서
      // 매번 새 파일이 쌓이지 않습니다(커밋이 지저분해지지 않게).
      const { createHash } = await import("node:crypto");
      const hash = createHash("sha256").update(buf).digest("hex").slice(0, 10);
      const ext = (url.split("?")[0].match(/\.(png|jpe?g|gif|webp|avif|svg)$/i) || [
        "",
        "png",
      ])[1].toLowerCase();
      const name = `${hash}.${ext}`;

      if (!DRY) {
        await mkdir(dir, { recursive: true });
        await writeFile(path.join(dir, name), buf);
      }

      /* 어디서 얼마나 큰 것을 받았는지 남깁니다. "화질이 안 좋다" 는
         이야기를 눈이 아니라 숫자로 확인하려는 것입니다. 프록시로 왔다면
         Notion 이 줄인 것이고, 원본 주소로 왔는데도 작다면 올릴 때
         이미 줄어든 것입니다. */
      const size = pixelSize(buf);
      const host = (() => { try { return new URL(from).host; } catch { return "?"; } })();
      const via = /notion\.so\/image/i.test(from) ? " 프록시" : " 원본주소";
      say(
        `    그림  ${name}  ${size ? size[0] + "×" + size[1] : "크기 불명"}` +
          `  ${Math.round(buf.length / 1024)}KB  ← ${host}${via}`,
      );

      out = out.split(url).join(name);
      n++;
    } catch (e) {
      /* 실패로 끝내지 않습니다(메일이 가지 않게). 대신 부른 쪽이 이 글을
         이번에는 쓰지 않고 지난번 것을 그대로 둡니다. 만료되는 Notion 주소가
         그대로 커밋되면 한 시간 뒤 그림이 깨지기 때문입니다. 다음 실행이
         새 주소로 다시 받습니다. */
      console.log(`::warning::그림을 받지 못했습니다 (${slug}): ${e.message}. 다음 실행에 다시 받습니다.`);
      failed++;
    }
  }

  return { markdown: out, count: n, failed };
}

/* ── 4. 프런트매터로 감싸기 ─────────────────────────────── */
const yamlStr = (s) => JSON.stringify(String(s)); // 따옴표·콜론을 안전하게

function frontmatter(meta) {
  const lines = ["---", `title: ${yamlStr(meta.title)}`, `date: ${meta.date}`];
  if (meta.summary) lines.push(`summary: ${yamlStr(meta.summary)}`);
  if (meta.tags.length) lines.push(`tags: [${meta.tags.map(yamlStr).join(", ")}]`);
  if (meta.updated) lines.push(`updated: ${meta.updated}`);
  if (!meta.published) lines.push("draft: true");
  lines.push(
    "# 이 파일은 Notion 에서 만들어졌습니다. 직접 고치면 다음 동기화에 덮입니다.",
    `# 원본: ${meta.url}`,
    "---",
    "",
  );
  return lines.join("\n");
}

/* ── 5. TIL ─────────────────────────────────────────────
   TIL 은 한 줄짜리라 본문을 받지 않습니다. **행의 제목 칸이 곧 문장**
   입니다. 속성만 읽어 content/til.json 하나로 씁니다.

   필요한 DB 속성
     이름(제목)  제목        문장. 칸 이름은 무엇이든 됩니다
     날짜        날짜        비우면 행을 만든 날을 씁니다
     태그        선택·다중   비워도 됩니다
     발행        체크박스     있으면 켠 행만 나갑니다. 칸이 없으면 전부 나갑니다

   제목 칸 안의 `코드`·굵게·기울임·링크는 그대로 살립니다. */
function richSegments(rich) {
  return (rich || [])
    .map((r) => {
      const seg = { text: r.plain_text || "" };
      const a = r.annotations || {};
      if (a.code) seg.code = true;
      if (a.bold) seg.bold = true;
      if (a.italic) seg.italic = true;
      if (a.strikethrough) seg.strike = true;
      const href = r.href || r.text?.link?.url;
      if (href && /^https?:\/\//i.test(href)) seg.href = href;
      return seg;
    })
    .filter((s) => s.text);
}

async function syncTil() {
  say("\n▸ Notion 에서 TIL 받기");

  /* TIL 을 못 읽어도 글 동기화까지 멈추면 안 됩니다. listPosts 는 실패하면
     프로세스를 끝내므로, 먼저 조용히 두드려 보고 안 되면 건너뜁니다.
     (기존 til.json 은 그대로 둡니다. 빈 목록으로 덮지 않습니다) */
  const body = JSON.stringify({ page_size: 1 });
  const ok = async (p) => !(await notion(p, { method: "POST", body }, { soft: true })).__error;
  if (!(await ok(`/data_sources/${TIL_SOURCE}/query`)) && !(await ok(`/databases/${TIL_SOURCE}/query`))) {
    // 실패 코드로 끝내지 않습니다. 끝내면 워크플로가 멈춰 글까지 커밋되지
    // 않습니다. 대신 Actions 화면에 노란 경고로 남깁니다.
    console.log(
      "::warning::TIL 데이터베이스를 읽지 못해 건너뜁니다. " +
        "ID 가 맞는지(DB → ··· → 데이터 소스 관리), TIL DB 를 통합에 연결했는지(DB → ··· → 연결) 확인하세요.",
    );
    return;
  }

  const pages = await listPosts(TIL_SOURCE);

  // 그림을 못 받은 TIL 은 지난번 것을 그대로 씁니다 (아래).
  let previous = new Map();
  try {
    const old = JSON.parse(await readFile(TIL_OUT, "utf8")).items || [];
    previous = new Map(old.map((i) => [i.id, i]));
  } catch {}

  const items = [];
  const problems = [];

  for (const page of pages) {
    const props = page.properties || {};
    // 제목 칸은 이름 대신 종류로 찾습니다. "Name" 이든 "이름" 이든 됩니다.
    const titleProp = Object.values(props).find((p) => p?.type === "title");
    const segments = richSegments(titleProp?.title);
    if (!segments.length) continue; // 빈 행 (Notion 이 미리 만들어 두는 줄)

    const pub = pick(props, FIELD.published);
    if (pub && pub.type === "checkbox" && !readCheck(pub)) continue;

    const date =
      readDate(pick(props, FIELD.date)) ||
      (page.created_time ? page.created_time.slice(0, 10) : null);
    if (!date) {
      problems.push(`TIL "${segments.map((s) => s.text).join("")}" — 날짜가 없습니다.`);
      continue;
    }

    /* 페이지 안에 적은 내용을 함께 받습니다. 제목 한 줄은 요약이고,
       펼치면 이 본문이 보입니다(명령어 메모 등). 비어 있으면 한 줄짜리
       TIL 로 남습니다. 그림은 content/til/<id> 로 받아 커밋합니다. */
    const shortid = page.id.replace(/-/g, "").slice(0, 12);
    const item = {
      id: page.id,
      date,
      tags: readTags(pick(props, FIELD.tags)),
      text: segments,
    };

    const { markdown } = await fetchMarkdown(page.id);
    let body = String(markdown || "").trim();
    if (body) {
      const dir = path.join(TIL_ASSETS, shortid);
      const asset = await downloadAssets(body, dir, shortid);
      if (asset.failed) {
        // 만료되는 주소가 커밋되지 않게, 지난번 것을 그대로 둡니다.
        // 처음 받는 TIL 이면 본문 없이 한 줄로 두고 다음 실행에 채웁니다.
        const prev = previous.get(page.id);
        say(`  보류  TIL ${date}  그림 ${asset.failed}개를 못 받아 ${prev ? "지난번 것을 씁니다" : "다음 실행에 본문을 채웁니다"}`);
        items.push(prev || item);
        continue;
      }
      body = asset.markdown.trim();
      item.body = body;
      if (asset.count) item.dir = shortid; // 그림이 있을 때만 폴더를 가리킵니다
    }

    items.push(item);
  }

  // 최신이 위로. 같은 날은 만든 순서의 반대(나중에 쓴 것이 위)로 둡니다.
  const created = new Map(pages.map((p) => [p.id, p.created_time || ""]));
  items.sort((a, b) =>
    a.date === b.date
      ? String(created.get(b.id)).localeCompare(String(created.get(a.id)))
      : b.date.localeCompare(a.date),
  );

  // 한 줄이 이상해도 나머지 TIL 과 글은 나가야 하므로 경고만 남깁니다.
  for (const p of problems) console.log("::warning::" + p);

  if (!DRY) {
    await mkdir(path.dirname(TIL_OUT), { recursive: true });
    await writeFile(TIL_OUT, JSON.stringify({ items }, null, 2) + "\n");

    // Notion 에서 지운 TIL 의 그림 폴더는 content/til 에서도 지웁니다.
    const kept = new Set(items.filter((i) => i.dir).map((i) => i.dir));
    if (existsSync(TIL_ASSETS)) {
      for (const e of await readdir(TIL_ASSETS, { withFileTypes: true })) {
        if (e.isDirectory() && !kept.has(e.name)) {
          await rm(path.join(TIL_ASSETS, e.name), { recursive: true, force: true });
          say(`  지움  til/${e.name} (TIL 에 없습니다)`);
        }
      }
    }
  }
  const withBody = items.filter((i) => i.body).length;
  say(`  ${DRY ? "[미리보기] " : ""}TIL ${items.length}개 (본문 있는 것 ${withBody}개)`);
}

/* ── 메인 ───────────────────────────────────────────────── */
async function main() {
  if (!TOKEN) die("NOTION_TOKEN 이 없습니다. GitHub Secrets 에 등록하세요.");
  if (!SOURCE) die("NOTION_DATA_SOURCE_ID 가 없습니다. 워크플로의 env 를 확인하세요.");

  say("▸ Notion 에서 목록 받기");
  const pages = await listPosts();
  say(`  ${pages.length}건`);

  if (!pages.length) {
    say("  DB 가 비어 있거나 통합이 볼 수 있는 행이 없습니다.");
  }

  const map = await loadMap(SLUG_MAP);
  const problems = [];
  const kept = new Set();
  let written = 0;
  let assets = 0;

  for (const page of pages) {
    const props = page.properties || {};
    const title = readTitle(pick(props, ["이름", "Name", "제목", "Title"]));
    const published = readCheck(pick(props, FIELD.published));
    const date =
      readDate(pick(props, FIELD.date)) ||
      (page.created_time ? page.created_time.slice(0, 10) : null);

    if (!title) {
      problems.push(`제목이 빈 행이 있습니다 (${page.id})`);
      continue;
    }
    if (!date) {
      problems.push(`"${title}" — 날짜가 없습니다. 날짜 속성을 채우세요.`);
      continue;
    }

    const typed = readText(pick(props, FIELD.slug));
    const { slug, assigned } = resolveSlug(map, { id: page.id, explicit: typed });

    if (typed && !normalizeSlug(typed)) {
      problems.push(
        `"${title}" — Slug "${typed}" 는 주소로 쓸 수 없습니다. ` +
          `소문자·숫자·하이픈만 됩니다(한글은 안 됩니다). 비우면 번호를 붙입니다.`,
      );
      continue;
    }

    kept.add(slug);

    const { markdown, truncated } = await fetchMarkdown(page.id);
    if (truncated) {
      say(`  ! ${slug} 은 너무 길어 일부만 받았습니다 (Notion 2만 블록 한도)`);
    }

    const dir = path.join(OUT, slug);
    const asset = await downloadAssets(markdown, dir, slug);
    assets += asset.count;

    /* 그림을 하나라도 못 받았으면 이번에는 이 글을 쓰지 않습니다.
       지난번에 받은 글이 있으면 그대로 사이트에 남고, 처음 받는 글이면
       다음 실행에 나타납니다. */
    if (asset.failed) {
      say(`  보류  ${slug}  그림 ${asset.failed}개를 못 받아 다음 실행으로 미룹니다`);
      continue;
    }

    const body =
      frontmatter({
        title,
        date,
        summary: readText(pick(props, FIELD.summary)),
        tags: readTags(pick(props, FIELD.tags)),
        updated: page.last_edited_time ? page.last_edited_time.slice(0, 10) : null,
        published,
        url: page.url || "",
      }) + asset.markdown.trim() + "\n";

    if (!DRY) {
      await mkdir(dir, { recursive: true });
      await writeFile(path.join(dir, "index.md"), body);
    }

    written++;
    say(
      `  ${published ? "발행" : "초안"}  ${slug}${assigned ? " (새 주소)" : ""}` +
        `  ${title}${asset.count ? `  그림 ${asset.count}` : ""}`,
    );
  }

  if (problems.length) {
    console.error("\n고쳐야 할 것이 있습니다:");
    for (const p of problems) console.error("  · " + p);
    console.error("");
    process.exitCode = 1;
  }

  /* Notion 에서 지운 글은 이 폴더에서도 지웁니다. content/writing/ 은
     건드리지 않습니다. 폴더를 나눈 이유가 이것입니다.

     폴더뿐 아니라 낱개 .md 파일도 봅니다. 동기화는 폴더 형태로 쓰지만
     손으로 넣어둔 파일이 남아 있을 수 있습니다. */
  if (existsSync(OUT) && !DRY) {
    for (const e of await readdir(OUT, { withFileTypes: true })) {
      const name = e.isDirectory() ? e.name : e.name.replace(/\.(md|markdown)$/i, "");
      if (kept.has(name)) continue;
      if (!e.isDirectory() && !/\.(md|markdown)$/i.test(e.name)) continue;
      await rm(path.join(OUT, e.name), { recursive: true, force: true });
      say(`  지움  ${e.name} (Notion 에 없습니다)`);
    }
  }

  if (!DRY) await saveMap(SLUG_MAP, map);

  say(
    `\n${DRY ? "[미리보기] " : ""}글 ${written}편, 그림 ${assets}개.` +
      ` 주소 대응표 next=${map.next}`,
  );

  if (TIL_SOURCE) await syncTil();
  else say("\n  (NOTION_TIL_DATA_SOURCE_ID 가 없어 TIL 은 건너뜁니다)");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
