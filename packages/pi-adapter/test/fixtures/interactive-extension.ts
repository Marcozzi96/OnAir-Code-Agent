import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export default function (pi: ExtensionAPI) {
  pi.registerCommand("onair-confirm", {
    description: "Verifica il round-trip interattivo di M1",
    handler: async (_args, ctx) => {
      const confirmed = await ctx.ui.confirm("Spike OnAir", "Confermi il round-trip RPC?");
      pi.appendEntry("onair-m1-spike", { confirmed });
    },
  });
}
