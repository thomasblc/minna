// Jarvis's shared brain lives in ../core, outside this project, so Metro must watch it.
const { getDefaultConfig } = require('expo/metro-config')
const path = require('path')
const config = getDefaultConfig(__dirname)
config.watchFolders = [path.resolve(__dirname, '..', 'core')]
config.resolver.nodeModulesPaths = [path.resolve(__dirname, 'node_modules')]
module.exports = config
