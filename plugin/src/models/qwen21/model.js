"use strict";
const config = require("./config");
const { buildGraph, validateCapabilities } = require("./workflow");
const { prepareInputs } = require("./inputs");

module.exports = Object.freeze({ ...config, prepareInputs, buildGraph, validateCapabilities });
