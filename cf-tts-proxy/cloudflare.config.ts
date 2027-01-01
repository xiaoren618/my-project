import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
	worker: {
		name: "moyun-tts-cf-proxy",
		compatibilityDate: "2026-12-17",
		entrypoint,
		placement: {
			region: "gcp:us-west1",
		},
		observability: {
			enabled: true,
			logs: { enabled: true },
			traces: { enabled: true, headSamplingRate: 0.05 },
			issues: { enabled: true },
		},
		env: {
			FISH_API_KEY: bindings.secret(),
			GEMINI_API_KEY: bindings.secret(),
			FISH_MODEL: bindings.text("s2.1-pro-free"),
			GEMINI_TTS_MODEL: bindings.text("gemini-3.8-flash-lite-tts"),
			GEMINI_TEXT_MODEL: bindings.text("gemini-3.5-flash-lite"),
			ALLOWED_ORIGINS: bindings.text(
				"https://xiaoren618.github.io,https://moyun-audio.sy169856982.workers.dev,https://localhost,capacitor://localhost,moyun://app",
			),
			APP_ACCESS_TOKEN: bindings.text(""),
		},
	},
});
