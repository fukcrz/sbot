import type { FastifyInstance } from "fastify";
import type { SaveFrpRequest } from "@sbot/protocol";
import type { FrpService } from "../frp.ts";
import { requireObject } from "../errors.ts";
import { objectBody } from "./shared.ts";

const SAVE_FRP_BODY = objectBody({
  server: { type: "string" },
  token: { type: ["string", "null"] },
  remotePort: { type: ["number", "string", "null"] },
  frpcPath: { type: ["string", "null"] },
  enabled: { type: "boolean" },
});

/** 内网穿透：直连后端配置与进程控制。 */
export function registerFrpRoutes(app: FastifyInstance, frp: FrpService): void {
  app.get("/api/frp", async () => frp.view());

  app.put<{ Body: SaveFrpRequest }>("/api/frp", { schema: { body: SAVE_FRP_BODY } }, async (req) => {
    const body = requireObject(req.body);
    const view = await frp.configure(body);
    req.log.info({ event: "frp.configured", enabled: view.enabled, configured: view.configured }, "frp.config.updated");
    return view;
  });

  app.post("/api/frp/start", async (req) => {
    const view = await frp.start();
    req.log.info({ event: "frp.start" }, "frp.start.requested");
    return view;
  });

  app.post("/api/frp/stop", async (req) => {
    const view = await frp.stop();
    req.log.info({ event: "frp.stop" }, "frp.stop.requested");
    return view;
  });
}
