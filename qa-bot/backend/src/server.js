import express from "express";
import cors from "cors";

const app = express();
app.use(cors());
app.use(express.json({ limit: "1mb" }));

/**
 * ENV
 * PROM_URL: e.g. http://prometheus:9090
 * LLM_BASE_URL: e.g. http://localhost:8081 (你自己的 LLM gateway) 或任何 provider
 * LLM_API_KEY: optional
 * LLM_MODEL: optional
 */
const PROM_URL = process.env.PROM_URL || "http://localhost:9090";
const LLM_BASE_URL = process.env.LLM_BASE_URL || "http://localhost:8081";
const LLM_API_KEY = process.env.LLM_API_KEY || "";
const LLM_MODEL = process.env.LLM_MODEL || "gpt-like-model";

/** ---------- Simple intent -> promql mapping (你可持續擴充) ---------- */
function buildPromQueries(question, ctx) {
  const q = question.toLowerCase();

  // 你 dashboard filter by ns 常用的 namespace
  const ns = ctx?.namespace ? ctx.namespace : "default";

  // Example intents
  if (q.includes("mariadb") || q.includes("mysql")) {
    return [
      {
        name: "mysql_up",
        promql: `mysql_up{namespace="${ns}"}`
      },
      {
        name: "qps_rate",
        promql: `sum(rate(mysql_global_status_questions{namespace="${ns}"}[1m]))`
      },
      {
        name: "threads_running_p95",
        promql: `quantile_over_time(0.95, mysql_global_status_threads_running{namespace="${ns}"}[5m])`
      },
      {
        name: "slow_queries_rate",
        promql: `sum(rate(mysql_global_status_slow_queries{namespace="${ns}"}[5m]))`
      }
    ];
  }

  if (q.includes("api") && (q.includes("latency") || q.includes("延遲"))) {
    // 你可以換成自己的 http histogram
    return [
      {
        name: "p95_latency_ms",
        promql: `histogram_quantile(0.95, sum(rate(http_request_duration_seconds_bucket{namespace="${ns}"}[5m])) by (le)) * 1000`
      },
      {
        name: "error_rate",
        promql: `sum(rate(http_requests_total{namespace="${ns}",status=~"5.."}[5m])) / sum(rate(http_requests_total{namespace="${ns}"}[5m]))`
      }
    ];
  }

  // default fallback: 只給你個活著 + cpu + mem 當範例
  return [
    { name: "up", promql: `up{namespace="${ns}"}` },
    { name: "cpu_iowait", promql: `avg(rate(node_cpu_seconds_total{mode="iowait",namespace="${ns}"}[5m]))` },
    { name: "mem_available_gb", promql: `avg(node_memory_MemAvailable_bytes{namespace="${ns}"}) / 1024 / 1024 / 1024` }
  ];
}

/** ---------- Prometheus query helper ---------- */
async function promQueryInstant(promql, timeSec = Math.floor(Date.now() / 1000)) {
  const url = new URL(`${PROM_URL}/api/v1/query`);
  url.searchParams.set("query", promql);
  url.searchParams.set("time", String(timeSec));

  const res = await fetch(url, { method: "GET" });
  if (!res.ok) throw new Error(`Prom query failed: ${res.status} ${await res.text()}`);
  const data = await res.json();
  if (data.status !== "success") throw new Error(`Prom query not success: ${JSON.stringify(data)}`);
  return data.data; // {resultType, result}
}

function summarizePromData(namedResults) {
  // namedResults: [{name, promql, data}]
  // 這裡先做最簡單摘要：只抓第一個 sample value（常用於已經 sum/avg 過的 query）
  const summary = {};
  const raw = {};

  for (const r of namedResults) {
    raw[r.name] = r.data;

    const result = r.data?.result || [];
    if (result.length === 0) {
      summary[r.name] = { value: null, note: "no_data" };
      continue;
    }

    // vector sample: result[0].value = [timestamp, "123"]
    const v = result[0].value?.[1];
    const num = v == null ? null : Number(v);
    summary[r.name] = { value: Number.isFinite(num) ? num : v };
  }

  return { summary, raw };
}

/** ---------- LLM call (模板：你可替換成 OpenAI / Azure / Ollama / 自建) ---------- */
async function callLLM({ question, promSummary, promRaw, ctx }) {
  const system = `
You are an SRE QA judge. 
Given: user question + Prometheus aggregated metrics, return:
- answer: short actionable answer
- health: Healthy|Degraded|Critical
- bottlenecks: array from [Connections, Locks, Slow Queries, IO, Memory, CPU, Latency, Errors, Unknown]
- evidence_top3: list of {field, value, why}
- confidence: 0-100
Rules:
- Only use provided metrics as evidence.
- If evidence is insufficient, say what to query next.
Return STRICT JSON.
`.trim();

  const user = {
    question,
    context: ctx || {},
    prom_summary: promSummary,
    // 你也可以把 promRaw 打開，但通常太大；先留可切換
    // prom_raw: promRaw
  };

  const payload = {
    model: LLM_MODEL,
    messages: [
      { role: "system", content: system },
      { role: "user", content: JSON.stringify(user) }
    ],
    temperature: 0.2
  };

  // 這裡假設你有一個 LLM gateway：POST /v1/chat/completions
  // 你可以用任何 provider，只要回傳格式能對上就行
  const res = await fetch(`${LLM_BASE_URL}/v1/chat/completions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(LLM_API_KEY ? { Authorization: `Bearer ${LLM_API_KEY}` } : {})
    },
    body: JSON.stringify(payload)
  });

  if (!res.ok) throw new Error(`LLM call failed: ${res.status} ${await res.text()}`);

  const data = await res.json();

  // 這裡做一個很通用的解析：取第一個 choice message content
  const content = data?.choices?.[0]?.message?.content;
  if (!content) throw new Error(`LLM response missing content: ${JSON.stringify(data)}`);

  // 要求 STRICT JSON，所以直接 parse
  try {
    return JSON.parse(content);
  } catch (e) {
    // 若模型偶爾包了 ```json ... ```
    const cleaned = content.replace(/```json|```/g, "").trim();
    return JSON.parse(cleaned);
  }
}

/** ---------- API ---------- */
app.post("/api/ask", async (req, res) => {
  try {
    const { question, context } = req.body || {};
    if (!question || typeof question !== "string") {
      return res.status(400).json({ error: "question is required" });
    }

    const queries = buildPromQueries(question, context);
    const now = Math.floor(Date.now() / 1000);

    const namedResults = [];
    for (const q of queries) {
      const data = await promQueryInstant(q.promql, now);
      namedResults.push({ ...q, data });
    }

    const { summary, raw } = summarizePromData(namedResults);

    const llmResult = await callLLM({
      question,
      promSummary: summary,
      promRaw: raw,
      ctx: context
    });

    res.json({
      question,
      context: context || {},
      promql: queries,
      prom_summary: summary,
      llm: llmResult
    });
  } catch (err) {
    res.status(500).json({
      error: String(err?.message || err),
      stack: process.env.NODE_ENV === "production" ? undefined : err?.stack
    });
  }
});

app.get("/healthz", (_req, res) => res.json({ ok: true }));

const port = process.env.PORT || 8080;
app.listen(port, () => console.log(`Backend listening on http://localhost:${port}`));