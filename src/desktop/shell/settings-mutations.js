// One owner coordinates scoped and full settings writes across product panels.
function settingsMutationBusy() {
    return !!(settingsState.loading || settingsState.saving || settingsState.mutationPending);
}

function beginSettingsMutation() {
    if (settingsMutationBusy()) throw new Error('设置正在读取或保存，请稍后再试。');
    const owner = {};
    settingsState.mutationPending = owner;
    return () => {
        if (settingsState.mutationPending === owner) settingsState.mutationPending = null;
    };
}
