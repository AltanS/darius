import { n as createRequestHandler } from "./assets/chunk-H4DAEOV7-CR45hqqP.js";
//#region server/load-context.ts
function loadContext(context) {
	return {
		viewer: context.viewer,
		nonce: context.nonce,
		canWrite: context.canWrite,
		status: () => context.status(),
		inbox: () => context.inbox(),
		ritual: (project, slug) => context.ritual(project, slug),
		vigil: (project, slug) => context.vigil(project, slug),
		run: (project, run) => context.run(project, run),
		milestone: (project, milestone) => context.milestone(project, milestone),
		system: () => context.system(),
		backups: () => context.backups(),
		findings: () => context.findings(),
		candles: () => context.candles(),
		candle: (project, key) => context.candle(project, key),
		emailSetUp: () => context.emailSetUp(),
		emailProblem: () => context.emailProblem(),
		activity: (project, options) => context.activity(project, options),
		pending: (project) => context.pending(project),
		followUp: (project, run) => context.followUp(project, run),
		peers: () => context.peers(),
		fleet: () => context.fleet(),
		workspaces: () => context.workspaces(),
		keys: () => context.keys(),
		login: () => context.login()
	};
}
//#endregion
//#region server/app.ts
/**
* The production entry: `darius serve` imports build/server/index.js and
* calls its default export with each request and a WebContext
* (src/web/api.ts). Everything is bundled into the build, so the file loads
* under Node and Bun with no node_modules beside it.
*/
var handle = createRequestHandler(() => import("./assets/server-build-BRQGF86G.js"), "production");
var handler = (request, context) => handle(request, loadContext(context));
//#endregion
export { handler as default };
