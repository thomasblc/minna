// Sets the Apple development team on the generated Xcode project.
//
// Without this, `expo run:ios --device` reaches the signing step with no team and
// either prompts (which a scripted build cannot answer) or fails outright. Setting
// it by hand in Xcode works exactly until the next `expo prebuild --clean`, which
// regenerates ios/ and throws it away. A config plugin is the only version of this
// that survives.
//
// CODE_SIGN_STYLE stays Automatic: Thomas's team has a wildcard provisioning profile,
// so Xcode registers the bundle id and issues the profile on its own.

const { withXcodeProject } = require("@expo/config-plugins");

const withSigningTeam = (config, { teamId } = {}) =>
  withXcodeProject(config, (cfg) => {
    if (!teamId) return cfg;
    const project = cfg.modResults;
    const configurations = project.pbxXCBuildConfigurationSection();

    for (const key of Object.keys(configurations)) {
      const buildSettings = configurations[key]?.buildSettings;
      // Skip the comment entries pbxproj interleaves into the section.
      if (!buildSettings || buildSettings.PRODUCT_NAME === undefined) continue;
      buildSettings.DEVELOPMENT_TEAM = teamId;
      buildSettings.CODE_SIGN_STYLE = "Automatic";
    }

    // The target-level attribute matters too: Xcode reads DevelopmentTeam from here
    // when it decides whether automatic signing is configured.
    const targetAttributes = project
      .getFirstProject()
      ?.firstProject?.attributes?.TargetAttributes;
    if (targetAttributes) {
      for (const targetKey of Object.keys(targetAttributes)) {
        targetAttributes[targetKey].DevelopmentTeam = teamId;
      }
    }

    return cfg;
  });

module.exports = withSigningTeam;
