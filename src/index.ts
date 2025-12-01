// ------------------------
// Durable Object：每个 channel 一个实例
// ------------------------
export class ChannelDurableObject {
  state: any;
  storage: any;

  constructor(state: any, env: any) {
    this.state = state;
    this.storage = state.storage;
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;
    const headers = { "Content-Type": "application/json; charset=utf-8" };

    // 发送方写入消息
    if (path === "/send" && request.method === "POST") {
      const body: any = await request.json();
      const text: string = body.text;

      if (!text || text.trim() === "") {
        return new Response(
          JSON.stringify({ ok: false, error: "empty" }),
          { status: 400, headers }
        );
      }

      await this.storage.put("text", text);
      await this.storage.put("ts", Date.now());

      // 可选：10 分钟后自动清理
      // @ts-ignore
      if (this.state.setAlarm) {
        // @ts-ignore
        this.state.setAlarm(new Date(Date.now() + 10 * 60 * 1000));
      }

      return new Response(JSON.stringify({ ok: true }), { headers });
    }

    // 接收方轮询
    if (path === "/poll") {
      const text = await this.storage.get("text");
      const ts = await this.storage.get("ts");

      // 没内容
      if (!text || !ts) {
        return new Response(
          JSON.stringify({ status: "waiting" }),
          { headers }
        );
      }

      // 读到就删，实现一次性
      await this.storage.delete("text");
      await this.storage.delete("ts");

      return new Response(
        JSON.stringify({ status: "delivered", text }),
        { headers }
      );
    }

    // 其他路径
    return new Response(
      JSON.stringify({ error: "not_found" }),
      { status: 404, headers }
    );
  }

  // 定时清理（上面 setAlarm 触发）
  // @ts-ignore
  async alarm() {
    await this.storage.delete("text");
    await this.storage.delete("ts");
  }
}

// ------------------------
// 主 Worker
// ------------------------
export default {
  async fetch(request: Request, env: any): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;

    // =========================
    // 1. 一次性消息：仍然用 KV
    // =========================

    // 创建一次性消息
    if (path === "/api/create" && request.method === "POST") {
      const body: any = await request.json();
      const text: string = body.text;

      if (!text || text.trim() === "") {
        return Response.json({ error: "empty_text" }, { status: 400 });
      }

      const token = crypto.randomUUID().replace(/-/g, "");
      await env.NOTES.put(token, text, { expirationTtl: 3600 }); // 1 小时

      return Response.json({
        url: `${url.origin}/view.html?token=${token}`
      });
    }

    // 读取并销毁一次性消息
    if (path === "/api/read") {
      const token = url.searchParams.get("token");

      if (!token) {
        return Response.json({ error: "no_token" }, { status: 400 });
      }

      const text = await env.NOTES.get(token);

      if (!text) {
        return Response.json({ error: "expired_or_not_found" });
      }

      await env.NOTES.delete(token);
      return Response.json({ text });
    }

    // =========================
    // 2. 反向通道：用 Durable Object
    // =========================

    // 创建通道（Receiver 调用）
    if (path === "/api/channel/create" && request.method === "POST") {
      const channel = crypto.randomUUID().replace(/-/g, "").slice(0, 8);

      // 触发实例初始化（可选）
      const id = env.CHANNEL.idFromName(channel);
      const stub = env.CHANNEL.get(id);
      await stub.fetch("https://dummy/init").catch(() => {});

      return Response.json({
        channel,
        url: `${url.origin}/sender.html?ch=${channel}`
      });
    }

    // 发送方写入
    if (path === "/api/channel/send" && request.method === "POST") {
      const body: any = await request.json();
      const channel: string = body.channel;
      const text: string = body.text;

      if (!channel || !text || text.trim() === "") {
        return Response.json(
          { ok: false, error: "bad_request" },
          { status: 400 }
        );
      }

      const id = env.CHANNEL.idFromName(channel);
      const stub = env.CHANNEL.get(id);

      const res = await stub.fetch("https://dummy/send", {
        method: "POST",
        body: JSON.stringify({ text }),
        headers: { "Content-Type": "application/json" }
      });

      const data = await res.json();
      return Response.json(data, { status: res.status });
    }

    // 接收方轮询
    if (path === "/api/channel/poll") {
      const channel = url.searchParams.get("channel");

      if (!channel) {
        return Response.json({ error: "no_channel" }, { status: 400 });
      }

      const id = env.CHANNEL.idFromName(channel);
      const stub = env.CHANNEL.get(id);

      const res = await stub.fetch("https://dummy/poll");
      const data = await res.json();
      return Response.json(data, { status: res.status });
    }

    // 兜底
    return new Response("Not Found", { status: 404 });
  }
};
