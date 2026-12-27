"use strict";
const config = require("./config");
const { prepareInput, buildWorkflow, validateCapabilities } = require("./workflow");

function buildGraph({ settings, image, factor }) {
  return buildWorkflow(settings, image, factor);
}

module.exports = Object.freeze({ ...config, prepareInput, buildGraph, validateCapabilities });
