import { onRequestGet as searchHandler } from "./functions/api/search.js";
import { onRequestGet as jobDetailHandler } from "./functions/api/job-detail.js";
import { handleTrackerRequest } from "./functions/api/tracker.js";
import { handleAtsFixRequest } from "./functions/api/ats-fix.js";

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const context = {
      request,
      env,
      waitUntil: (promise) => ctx.waitUntil(promise),
    };

    if (url.pathname === "/api/search") {
      return searchHandler(context);
    }

    if (url.pathname === "/api/job-detail") {
      return jobDetailHandler(context);
    }

    if (url.pathname === "/api/tracker") {
      return handleTrackerRequest(request, env);
    }

    if (url.pathname === "/api/ats-fix") {
      return handleAtsFixRequest(request, env);
    }

    if (env.ASSETS) {
      return env.ASSETS.fetch(request);
    }

    return new Response("Not Found", { status: 404 });
  },
};
