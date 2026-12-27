"use strict";
// Existing smoke scripts use this Qwen-only entry with a default server.
const workflow = require("./models/qwen21/workflow");
const { DEFAULT_SERVER } = require("./models/settings");
module.exports = { ...workflow, model: require("./models/qwen21/model"), DEFAULTS: Object.freeze({ server: DEFAULT_SERVER, ...workflow.DEFAULTS }) };
