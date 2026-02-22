import { useMemo, useState } from "react";

const BACKEND_URL = import.meta.env.VITE_BACKEND_URL || "http://localhost:8080";

function pretty(obj) {
  return JSON.stringify(obj, null, 2);
}

export default function App() {
  const [namespace, setNamespace] = useState("default");
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);

  const [messages, setMessages] = useState([
    {
      role: "assistant",
      content:
        "你可以問我：\n- mariadb 目前健康嗎？\n- api latency 是否異常？\n我會去撈 PromQL 再用 LLM 判斷，回你 evidence。"
    }
  ]);

  const canSend = useMemo(() => input.trim().length > 0 && !busy, [input, busy]);

  async function send() {
    if (!canSend) return;

    const question = input.trim();
    setInput("");
    setMessages((m) => [...m, { role: "user", content: question }]);
    setBusy(true);

    try {
      const res = await fetch(`/api/ask`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          question,
          context: { namespace }
        })
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || "request failed");

      const llm = data.llm;

      const answerText = [
        `【Health】${llm.health}（confidence: ${llm.confidence}）`,
        llm.answer ? `\n${llm.answer}` : "",
        llm.bottlenecks?.length ? `\n【Bottlenecks】${llm.bottlenecks.join(", ")}` : "",
        llm.evidence_top3?.length
          ? `\n【Evidence】\n- ${llm.evidence_top3
              .map((e) => `${e.field}=${e.value} (${e.why})`)
              .join("\n- ")}`
          : "",
        `\n\n【Prom Summary】\n${pretty(data.prom_summary)}`
      ].join("");

      setMessages((m) => [...m, { role: "assistant", content: answerText }]);
    } catch (e) {
      setMessages((m) => [
        ...m,
        { role: "assistant", content: `發生錯誤：${String(e.message || e)}` }
      ]);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={{ fontFamily: "system-ui", maxWidth: 980, margin: "0 auto", padding: 16 }}>
      <h2>QA Bot（PromQL + LLM Judge）</h2>

      <div style={{ display: "flex", gap: 12, alignItems: "center", marginBottom: 12 }}>
        <label>
          namespace：
          <input
            value={namespace}
            onChange={(e) => setNamespace(e.target.value)}
            style={{ marginLeft: 8, padding: 6, width: 220 }}
            placeholder="e.g. fz1"
          />
        </label>

        <span style={{ opacity: 0.7 }}>
          Backend: {BACKEND_URL} {busy ? "（查詢中…）" : ""}
        </span>
      </div>

      <div
        style={{
          border: "1px solid #ddd",
          borderRadius: 12,
          padding: 12,
          height: 520,
          overflow: "auto",
          background: "#fff"
        }}
      >
        {messages.map((m, idx) => (
          <div key={idx} style={{ marginBottom: 12 }}>
            <div style={{ fontWeight: 700, marginBottom: 4 }}>
              {m.role === "user" ? "你" : "Bot"}
            </div>
            <pre style={{ whiteSpace: "pre-wrap", margin: 0, lineHeight: 1.4 }}>
              {m.content}
            </pre>
          </div>
        ))}
      </div>

      <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
        <input
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              send();
            }
          }}
          placeholder="輸入你的問題，例如：mariadb 最近 5 分鐘正常嗎？"
          style={{ flex: 1, padding: 10, borderRadius: 10, border: "1px solid #ddd" }}
        />
        <button
          onClick={send}
          disabled={!canSend}
          style={{
            padding: "10px 14px",
            borderRadius: 10,
            border: "1px solid #ddd",
            cursor: canSend ? "pointer" : "not-allowed"
          }}
        >
          送出
        </button>
      </div>

      <p style={{ opacity: 0.7, marginTop: 10 }}>
        Enter 送出；Shift+Enter 換行。後端會用 namespace 當 filter，映射出一組 PromQL 查詢再判斷。
      </p>
    </div>
  );
}