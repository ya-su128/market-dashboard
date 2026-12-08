// 毎日1回、ドル円とゴールドの日足を集めて data/ に保存する。
// 取り先を差し替えるときは、SOURCES の中の関数だけを書き換える。
// 前回までのデータと合わせて保存するので、日がたつほど過去の分がたまっていく。

import { readFile, writeFile } from "node:fs/promises";

const UA = { "User-Agent": "market-dashboard (github.com/ya-su128/market-dashboard)" };
const DATA_DIR = new URL("../data/", import.meta.url);

// 今日（UTC）の日付。まだ終わっていない当日の足は使わない。
const todayUtc = new Date().toISOString().slice(0, 10);

function daysAgo(n) {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - n);
  return d.toISOString().slice(0, 10);
}

async function getJson(url) {
  const res = await fetch(url, { headers: UA });
  if (!res.ok) throw new Error(`${url} -> HTTP ${res.status}`);
  return res.json();
}

const SOURCES = {
  // ドル円：Frankfurter（1日1つの値。線グラフ用）
  usdjpy: {
    file: "usdjpy.json",
    meta: { name: "ドル円", unit: "円", chart: "line", source: "Frankfurter (frankfurter.dev)" },
    async fetch() {
      const json = await getJson(
        `https://api.frankfurter.dev/v1/${daysAgo(730)}..?from=USD&to=JPY`
      );
      return Object.entries(json.rates).map(([d, r]) => ({ d, c: r.JPY }));
    },
    valid: (p) => typeof p.c === "number" && p.c > 0,
  },

  // ゴールド：XAUS（日足。ローソク足用。ドル建て・1トロイオンス）
  gold: {
    file: "gold.json",
    meta: { name: "ゴールド", unit: "ドル/トロイオンス", chart: "candle", source: "XAUS (xaus.com)" },
    async fetch() {
      const json = await getJson("https://xaus.com/api/v1/chart?range=2y");
      if (json.interval !== "1d") throw new Error(`gold: 日足ではありません (${json.interval})`);
      return json.points.map((p) => ({
        d: new Date(p.t * 1000).toISOString().slice(0, 10),
        o: p.o, h: p.h, l: p.l, c: p.c,
      }));
    },
    // 始値・終値が高値と安値の間にあるか（ありえない組み合わせを外す）
    valid: (p) =>
      [p.o, p.h, p.l, p.c].every((v) => typeof v === "number" && v > 0) &&
      p.l <= Math.min(p.o, p.c) && p.h >= Math.max(p.o, p.c),
  },
};

async function readOld(file) {
  try {
    return JSON.parse(await readFile(new URL(file, DATA_DIR), "utf8")).points ?? [];
  } catch {
    return [];
  }
}

let failed = false;

for (const [key, src] of Object.entries(SOURCES)) {
  try {
    const fresh = await src.fetch();
    const done = fresh.filter((p) => p.d < todayUtc); // 当日分は外す
    const good = done.filter(src.valid);
    const dropped = done.filter((p) => !src.valid(p)).map((p) => p.d);

    // 前回までの分と合わせる（同じ日付は新しい値で上書き）
    const byDate = new Map((await readOld(src.file)).map((p) => [p.d, p]));
    for (const p of good) byDate.set(p.d, p);
    const points = [...byDate.values()].sort((a, b) => a.d.localeCompare(b.d));

    const out = { ...src.meta, updatedAt: new Date().toISOString(), points };
    await writeFile(new URL(src.file, DATA_DIR), JSON.stringify(out) + "\n");

    console.log(
      `${key}: ${points.length}件 (${points[0]?.d}〜${points.at(-1)?.d})` +
        (dropped.length ? ` / 不自然な値で外した日: ${dropped.join(", ")}` : "")
    );
  } catch (e) {
    failed = true;
    console.error(`${key}: 失敗 ${e.message}`);
  }
}

if (failed) process.exit(1);
