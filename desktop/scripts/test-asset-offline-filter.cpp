// Test-only Windows helper. Dynamic filters expire when the engine handle closes.
#include <windows.h>
#include <fwpmu.h>
#include <cstdio>
#pragma comment(lib, "fwpuclnt.lib")
#pragma comment(lib, "uuid.lib")

int wmain(int argc, wchar_t** argv) {
    if (argc != 3) return ERROR_INVALID_PARAMETER;
    FWP_BYTE_BLOB* app = nullptr;
    DWORD error = FwpmGetAppIdFromFileName0(argv[1], &app);
    if (error) return error;
    FWPM_SESSION0 session{};
    session.flags = FWPM_SESSION_FLAG_DYNAMIC;
    HANDLE engine = nullptr;
    error = FwpmEngineOpen0(nullptr, RPC_C_AUTHN_WINNT, nullptr, &session, &engine);
    if (!error) {
        FWPM_FILTER_CONDITION0 condition{};
        condition.fieldKey = FWPM_CONDITION_ALE_APP_ID;
        condition.matchType = FWP_MATCH_EQUAL;
        condition.conditionValue.type = FWP_BYTE_BLOB_TYPE;
        condition.conditionValue.byteBlob = app;
        const GUID layers[] = {FWPM_LAYER_ALE_AUTH_CONNECT_V4, FWPM_LAYER_ALE_AUTH_CONNECT_V6};
        for (const GUID& layer : layers) {
            FWPM_FILTER0 filter{};
            filter.displayData.name = const_cast<wchar_t*>(L"TempKit isolated candidate offline test");
            filter.layerKey = layer;
            filter.subLayerKey = FWPM_SUBLAYER_UNIVERSAL;
            filter.action.type = FWP_ACTION_BLOCK;
            filter.numFilterConditions = 1;
            filter.filterCondition = &condition;
            error = FwpmFilterAdd0(engine, &filter, nullptr, nullptr);
            if (error) break;
        }
        if (!error) {
            HANDLE ready = OpenEventW(EVENT_MODIFY_STATE, FALSE, argv[2]);
            if (!ready) error = GetLastError();
            else {
                SetEvent(ready);
                CloseHandle(ready);
                Sleep(60000);
            }
        }
        FwpmEngineClose0(engine);
    }
    FwpmFreeMemory0(reinterpret_cast<void**>(&app));
    return error;
}
