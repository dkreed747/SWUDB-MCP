// The release version, read from package.json so there is one place to change it (npm version
// does). Wrangler's bundler inlines the JSON; Node's test runner loads it as a JSON module.
import pkg from "../package.json" with { type: "json" };

/** The package.json version, e.g. "2.0.0". Sent as the MCP serverInfo version and in the User-Agent. */
export const VERSION: string = pkg.version;
