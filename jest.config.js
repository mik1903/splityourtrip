const { createDefaultPreset } = require("ts-jest");

const tsJestTransformCfg = createDefaultPreset().transform;

/** @type {import("jest").Config} **/
module.exports = {
  setupFiles: ['<rootDir>/tests/fileSystemMock.js'],
  testEnvironment: "node",
  transform: {
    ...tsJestTransformCfg,
  },
};