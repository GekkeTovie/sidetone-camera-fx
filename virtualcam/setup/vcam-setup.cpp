/*
 * SideTone Camera FX virtual camera setup helper.
 *
 * Checks, installs and removes the bundled OBS Virtual Camera DirectShow
 * filter. The filter source and GPL-2.0 licence are in virtualcam/obs-studio.
 *
 * Usage:
 *   camera-fx-vcam-setup.exe status [--json]
 *   camera-fx-vcam-setup.exe install [--elevate [--result <file>]]
 *   camera-fx-vcam-setup.exe uninstall [--elevate [--result <file>]]
 *
 * Install copies the DLLs + placeholder.png from the folder of this exe to
 * %ProgramFiles%\SideTone Camera FX\virtualcam and registers them with the
 * matching 64-bit or 32-bit regsvr32.exe. Registration writes to HKLM, so it
 * needs Administrator rights; --elevate shows a UAC prompt when needed.
 */
#include <windows.h>
#include <shlobj.h>
#include <shellapi.h>
#include <stdint.h>
#include <stdio.h>

#include <string>
#include <vector>

namespace {

const wchar_t *kClsid = L"{A3FCE0F5-3493-419F-958A-ABA1250EC20B}";
const wchar_t *kCategory = L"{860BB310-5D01-11d0-BD3B-00A0C911CE86}";
const wchar_t *kTargetRelative = L"SideTone Camera FX\\virtualcam";
const wchar_t *kDll64Name = L"obs-virtualcam-module64.dll";
const wchar_t *kDll32Name = L"obs-virtualcam-module32.dll";
const wchar_t *kPlaceholderName = L"placeholder.png";

std::wstring g_resultPath;

std::string toUtf8(const std::wstring &text) {
    if (text.empty()) return {};
    int size = WideCharToMultiByte(CP_UTF8, 0, text.data(), static_cast<int>(text.size()), nullptr, 0, nullptr, nullptr);
    if (size <= 0) return {};
    std::string out(static_cast<size_t>(size), '\0');
    WideCharToMultiByte(CP_UTF8, 0, text.data(), static_cast<int>(text.size()), &out[0], size, nullptr, nullptr);
    return out;
}

void emitLine(const std::wstring &line) {
    std::string utf8 = toUtf8(line) + "\n";
    fwrite(utf8.data(), 1, utf8.size(), stdout);
    fflush(stdout);
    if (!g_resultPath.empty()) {
        HANDLE h = CreateFileW(g_resultPath.c_str(), FILE_APPEND_DATA, FILE_SHARE_READ | FILE_SHARE_WRITE, nullptr,
                               OPEN_ALWAYS, FILE_ATTRIBUTE_NORMAL, nullptr);
        if (h != INVALID_HANDLE_VALUE) {
            DWORD written = 0;
            WriteFile(h, utf8.data(), static_cast<DWORD>(utf8.size()), &written, nullptr);
            CloseHandle(h);
        }
    }
}

std::wstring exeDir() {
    wchar_t path[MAX_PATH * 4];
    DWORD len = GetModuleFileNameW(nullptr, path, static_cast<DWORD>(sizeof(path) / sizeof(path[0])));
    if (len == 0 || len >= sizeof(path) / sizeof(path[0])) return L".";
    std::wstring full(path, len);
    size_t slash = full.find_last_of(L"\\/");
    return slash == std::wstring::npos ? L"." : full.substr(0, slash);
}

std::wstring exePath() {
    wchar_t path[MAX_PATH * 4];
    DWORD len = GetModuleFileNameW(nullptr, path, static_cast<DWORD>(sizeof(path) / sizeof(path[0])));
    return std::wstring(path, len);
}

std::wstring programFilesDir() {
    wchar_t path[MAX_PATH];
    if (SUCCEEDED(SHGetFolderPathW(nullptr, CSIDL_PROGRAM_FILES, nullptr, SHGFP_TYPE_CURRENT, path))) {
        return path;
    }
    wchar_t env[MAX_PATH];
    DWORD n = GetEnvironmentVariableW(L"ProgramFiles", env, MAX_PATH);
    return n > 0 && n < MAX_PATH ? std::wstring(env, n) : L"C:\\Program Files";
}

std::wstring targetDir() {
    return programFilesDir() + L"\\" + kTargetRelative;
}

std::wstring systemDir(bool wow64) {
    wchar_t path[MAX_PATH];
    UINT n = GetSystemDirectoryW(path, MAX_PATH);
    std::wstring dir = n > 0 ? std::wstring(path, n) : L"C:\\Windows\\System32";
    if (wow64) {
        size_t pos = dir.find_last_of(L"\\/");
        if (pos != std::wstring::npos) dir = dir.substr(0, pos) + L"\\SysWOW64";
    }
    return dir;
}

bool fileExists(const std::wstring &path) {
    DWORD attrs = GetFileAttributesW(path.c_str());
    return attrs != INVALID_FILE_ATTRIBUTES && (attrs & FILE_ATTRIBUTE_DIRECTORY) == 0;
}

bool filesEqual(const std::wstring &a, const std::wstring &b) {
    HANDLE ha = CreateFileW(a.c_str(), GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, nullptr,
                            OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, nullptr);
    if (ha == INVALID_HANDLE_VALUE) return false;
    HANDLE hb = CreateFileW(b.c_str(), GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, nullptr,
                            OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, nullptr);
    if (hb == INVALID_HANDLE_VALUE) {
        CloseHandle(ha);
        return false;
    }
    LARGE_INTEGER sa = {}, sb = {};
    bool same = GetFileSizeEx(ha, &sa) && GetFileSizeEx(hb, &sb) && sa.QuadPart == sb.QuadPart;
    char ba[65536], bb[65536];
    while (same) {
        DWORD ra = 0, rb = 0;
        if (!ReadFile(ha, ba, sizeof(ba), &ra, nullptr) || !ReadFile(hb, bb, sizeof(bb), &rb, nullptr)) {
            same = false;
            break;
        }
        if (ra != rb || memcmp(ba, bb, ra) != 0) {
            same = false;
            break;
        }
        if (ra == 0) break;
    }
    CloseHandle(ha);
    CloseHandle(hb);
    return same;
}

bool dirExists(const std::wstring &path) {
    DWORD attrs = GetFileAttributesW(path.c_str());
    return attrs != INVALID_FILE_ATTRIBUTES && (attrs & FILE_ATTRIBUTE_DIRECTORY) != 0;
}

bool regDefault(HKEY root, const std::wstring &subkey, std::wstring &out) {
    HKEY key = nullptr;
    if (RegOpenKeyExW(root, subkey.c_str(), 0, KEY_READ | KEY_WOW64_64KEY, &key) != ERROR_SUCCESS) return false;
    DWORD type = 0;
    DWORD bytes = 0;
    LONG rc = RegQueryValueExW(key, nullptr, nullptr, &type, nullptr, &bytes);
    if (rc != ERROR_SUCCESS || (type != REG_SZ && type != REG_EXPAND_SZ) || bytes == 0) {
        RegCloseKey(key);
        return false;
    }
    std::vector<wchar_t> buf(bytes / sizeof(wchar_t) + 2, L'\0');
    rc = RegQueryValueExW(key, nullptr, nullptr, &type, reinterpret_cast<BYTE *>(buf.data()), &bytes);
    RegCloseKey(key);
    if (rc != ERROR_SUCCESS) return false;
    out.assign(buf.data());
    return true;
}

bool regKeyExists(HKEY root, const std::wstring &subkey) {
    HKEY key = nullptr;
    if (RegOpenKeyExW(root, subkey.c_str(), 0, KEY_READ | KEY_WOW64_64KEY, &key) != ERROR_SUCCESS) return false;
    RegCloseKey(key);
    return true;
}

struct Status {
    bool installed = false;
    bool complete = false;
    std::wstring dll64;
    std::wstring dll32;
    bool dll64Exists = false;
    bool dll32Exists = false;
    bool directShow64 = false;
    bool directShow32 = false;
};

Status readStatus() {
    Status s;
    const std::wstring base = std::wstring(L"SOFTWARE\\Classes\\");
    const std::wstring clsClsid = std::wstring(L"CLSID\\") + kClsid;
    const std::wstring catInstance = std::wstring(L"CLSID\\") + kCategory + L"\\Instance\\" + kClsid;
    regDefault(HKEY_LOCAL_MACHINE, base + L"CLSID\\" + kClsid + L"\\InprocServer32", s.dll64);
    regDefault(HKEY_LOCAL_MACHINE, base + L"WOW6432Node\\CLSID\\" + kClsid + L"\\InprocServer32", s.dll32);
    s.dll64Exists = !s.dll64.empty() && fileExists(s.dll64);
    s.dll32Exists = !s.dll32.empty() && fileExists(s.dll32);
    s.directShow64 = regKeyExists(HKEY_LOCAL_MACHINE, base + catInstance);
    s.directShow32 = regKeyExists(HKEY_LOCAL_MACHINE, base + L"WOW6432Node\\" + catInstance);
    s.installed = (s.dll64Exists || s.dll32Exists);
    s.complete = s.dll64Exists && s.dll32Exists && s.directShow64 && s.directShow32;
    return s;
}

std::wstring jsonString(const std::wstring &value) {
    if (value.empty()) return L"null";
    std::wstring out = L"\"";
    for (wchar_t ch : value) {
        if (ch == L'\\') out += L"\\\\";
        else if (ch == L'\"') out += L"\\\"";
        else if (ch == L'\n') out += L"\\n";
        else if (ch == L'\r') out += L"\\r";
        else out += ch;
    }
    out += L"\"";
    return out;
}

bool isAdmin() {
    HANDLE token = nullptr;
    if (!OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &token)) return false;
    TOKEN_ELEVATION elevation = {};
    DWORD size = 0;
    bool admin = false;
    if (GetTokenInformation(token, TokenElevation, &elevation, sizeof(elevation), &size)) {
        admin = elevation.TokenIsElevated != 0;
    }
    CloseHandle(token);
    return admin;
}

std::wstring quoteArg(const std::wstring &value) {
    std::wstring out = L"\"";
    size_t backslashes = 0;
    for (wchar_t ch : value) {
        if (ch == L'\\') {
            ++backslashes;
        } else if (ch == L'"') {
            out.append(backslashes * 2 + 1, L'\\');
            out += L'"';
            backslashes = 0;
        } else {
            out.append(backslashes, L'\\');
            backslashes = 0;
            out += ch;
        }
    }
    out.append(backslashes * 2, L'\\');
    out += L'"';
    return out;
}

DWORD runProcess(const std::wstring &application, std::wstring commandLine) {
    STARTUPINFOW si = {};
    si.cb = sizeof(si);
    PROCESS_INFORMATION pi = {};
    std::vector<wchar_t> cmd(commandLine.begin(), commandLine.end());
    cmd.push_back(L'\0');
    if (!CreateProcessW(application.empty() ? nullptr : application.c_str(), cmd.data(), nullptr, nullptr, FALSE,
                        CREATE_NO_WINDOW, nullptr, nullptr, &si, &pi)) {
        return 0xFFFFFFFFu;
    }
    WaitForSingleObject(pi.hProcess, 30000);
    DWORD exitCode = 0xFFFFFFFFu;
    GetExitCodeProcess(pi.hProcess, &exitCode);
    CloseHandle(pi.hThread);
    CloseHandle(pi.hProcess);
    return exitCode;
}

DWORD runRegsvr32(bool x86, const std::wstring &dll, bool unregister) {
    const std::wstring exe = systemDir(x86) + L"\\regsvr32.exe";
    std::wstring command = quoteArg(exe);
    command += unregister ? L" /u /s " : L" /i /s ";
    command += quoteArg(dll);
    return runProcess(exe, command);
}

void deleteRegKey(const std::wstring &subkey) {
    RegDeleteTreeW(HKEY_LOCAL_MACHINE, subkey.c_str());
}

void deleteOrSchedule(const std::wstring &file) {
    if (DeleteFileW(file.c_str())) return;
    DWORD err = GetLastError();
    if (err != ERROR_SHARING_VIOLATION && err != ERROR_ACCESS_DENIED) return;
    // A process has the filter DLL loaded. Rename it aside so the folder can be
    // reused and schedule the old file for deletion on the next reboot.
    std::wstring backup = file + L".old" + std::to_wstring(GetCurrentProcessId());
    DeleteFileW(backup.c_str());
    if (MoveFileExW(file.c_str(), backup.c_str(), 0)) {
        if (!DeleteFileW(backup.c_str())) MoveFileExW(backup.c_str(), nullptr, MOVEFILE_DELAY_UNTIL_REBOOT);
    }
}

bool removeTargetDirectory() {
    const std::wstring target = targetDir();
    WIN32_FIND_DATAW fd = {};
    HANDLE find = FindFirstFileW((target + L"\\*").c_str(), &fd);
    if (find != INVALID_HANDLE_VALUE) {
        do {
            if (fd.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) continue;
            deleteOrSchedule(target + L"\\" + fd.cFileName);
        } while (FindNextFileW(find, &fd));
        FindClose(find);
    }
    RemoveDirectoryW(target.c_str());
    size_t slash = target.find_last_of(L"\\/");
    if (slash != std::wstring::npos) {
        RemoveDirectoryW(target.substr(0, slash).c_str());
    }
    return !dirExists(target);
}

void printStatus(const Status &s, bool json) {
    const std::wstring target = targetDir();
    if (json) {
        std::wstring line = L"{\"supported\":true";
        line += std::wstring(L",\"installed\":") + (s.installed ? L"true" : L"false");
        line += std::wstring(L",\"complete\":") + (s.complete ? L"true" : L"false");
        line += L",\"dll64\":" + jsonString(s.dll64);
        line += L",\"dll32\":" + jsonString(s.dll32);
        line += std::wstring(L",\"dll64Exists\":") + (s.dll64Exists ? L"true" : L"false");
        line += std::wstring(L",\"dll32Exists\":") + (s.dll32Exists ? L"true" : L"false");
        line += std::wstring(L",\"directShow64\":") + (s.directShow64 ? L"true" : L"false");
        line += std::wstring(L",\"directShow32\":") + (s.directShow32 ? L"true" : L"false");
        line += L",\"target\":" + jsonString(target);
        line += std::wstring(L",\"admin\":") + (isAdmin() ? L"true" : L"false") + L"}";
        emitLine(line);
        return;
    }
    emitLine(L"SideTone Camera FX virtual camera");
    emitLine(std::wstring(L"  CLSID:        ") + kClsid);
    emitLine(std::wstring(L"  Install path: ") + target);
    if (s.installed) {
        emitLine(std::wstring(L"  Status:       installed") + (s.complete ? L"" : L" (incomplete)"));
    } else {
        emitLine(L"  Status:       not installed");
    }
    std::wstring line64 = L"  64-bit DLL:   ";
    if (s.dll64.empty()) line64 += L"(not registered)";
    else line64 += s.dll64 + (s.dll64Exists ? L" (ok)" : L" (missing!)");
    emitLine(line64);
    std::wstring line32 = L"  32-bit DLL:   ";
    if (s.dll32.empty()) line32 += L"(not registered)";
    else line32 += s.dll32 + (s.dll32Exists ? L" (ok)" : L" (missing!)");
    emitLine(line32);
    emitLine(std::wstring(L"  DirectShow:   64-bit=") + (s.directShow64 ? L"yes" : L"no") + L" 32-bit=" + (s.directShow32 ? L"yes" : L"no"));
    emitLine(std::wstring(L"  Admin rights: ") + (isAdmin() ? L"yes" : L"no"));
}

int doStatus(bool json) {
    printStatus(readStatus(), json);
    return 0;
}

int doInstall() {
    Status before = readStatus();
    const std::wstring source = exeDir();
    const std::wstring src64 = source + L"\\" + kDll64Name;
    const std::wstring src32 = source + L"\\" + kDll32Name;
    const std::wstring srcPng = source + L"\\" + kPlaceholderName;
    for (const std::wstring &file : {src64, src32, srcPng}) {
        if (!fileExists(file)) {
            emitLine(L"ERROR: Missing bundled virtual camera file: " + file);
            return 1;
        }
    }

    const std::wstring target = targetDir();
    const std::wstring dst64 = target + L"\\" + kDll64Name;
    const std::wstring dst32 = target + L"\\" + kDll32Name;
    const std::wstring dstPng = target + L"\\" + kPlaceholderName;
    if (before.installed && before.complete && !before.dll64.empty() && !before.dll32.empty() &&
        _wcsicmp(before.dll64.c_str(), dst64.c_str()) == 0 && _wcsicmp(before.dll32.c_str(), dst32.c_str()) == 0 &&
        filesEqual(src64, dst64) && filesEqual(src32, dst32) && filesEqual(srcPng, dstPng)) {
        emitLine(L"Virtual camera is already installed at " + target + L".");
        return 0;
    }
    if (before.installed) {
        emitLine(L"Existing Virtual Camera registration found:");
        if (!before.dll64.empty()) emitLine(L"  " + before.dll64);
        if (!before.dll32.empty()) emitLine(L"  " + before.dll32);
        emitLine(L"Replacing it with the bundled SideTone Camera FX copy.");
    }

    int createRc = SHCreateDirectoryExW(nullptr, target.c_str(), nullptr);
    if (createRc != ERROR_SUCCESS && createRc != ERROR_ALREADY_EXISTS && createRc != ERROR_FILE_EXISTS) {
        emitLine(L"ERROR: Could not create install folder " + target + L" (error " + std::to_wstring(createRc) + L").");
        return 1;
    }
    auto copyOne = [&](const std::wstring &src, const std::wstring &dst) -> bool {
        if (CopyFileW(src.c_str(), dst.c_str(), FALSE)) return true;
        DWORD err = GetLastError();
        if (err == ERROR_SHARING_VIOLATION || err == ERROR_ACCESS_DENIED) {
            // The filter DLL may be loaded by any app that enumerated cameras
            // (OBS, browser, Logitech, SideTone). A loaded DLL cannot be
            // overwritten, but it can be renamed aside; the old copy is then
            // deleted at the next reboot.
            std::wstring backup = dst + L".old" + std::to_wstring(GetCurrentProcessId());
            DeleteFileW(backup.c_str());
            if (MoveFileExW(dst.c_str(), backup.c_str(), 0)) {
                if (CopyFileW(src.c_str(), dst.c_str(), FALSE)) {
                    if (!DeleteFileW(backup.c_str())) MoveFileExW(backup.c_str(), nullptr, MOVEFILE_DELAY_UNTIL_REBOOT);
                    return true;
                }
                MoveFileExW(backup.c_str(), dst.c_str(), 0);
                err = GetLastError();
            } else {
                err = GetLastError();
            }
        }
        emitLine(L"ERROR: Could not copy " + src + L" to " + dst + L" (error " + std::to_wstring(err) + L"). Close apps using the camera and retry as Administrator.");
        return false;
    };
    if (!copyOne(src64, dst64) || !copyOne(src32, dst32) || !copyOne(srcPng, dstPng)) {
        emitLine(L"ERROR: Could not copy the virtual camera files to " + target + L". Close apps using the camera and retry as Administrator.");
        return 1;
    }

    DWORD code64 = runRegsvr32(false, dst64, false);
    DWORD code32 = runRegsvr32(true, dst32, false);
    Status after = readStatus();
    bool ok64 = code64 == 0 && after.dll64Exists && _wcsicmp(after.dll64.c_str(), dst64.c_str()) == 0;
    bool ok32 = code32 == 0 && after.dll32Exists && _wcsicmp(after.dll32.c_str(), dst32.c_str()) == 0;
    if (!(ok64 && ok32 && after.complete)) {
        runRegsvr32(false, dst64, true);
        runRegsvr32(true, dst32, true);
        deleteRegKey(std::wstring(L"SOFTWARE\\Classes\\CLSID\\") + kClsid);
        deleteRegKey(std::wstring(L"SOFTWARE\\Classes\\WOW6432Node\\CLSID\\") + kClsid);
        deleteRegKey(std::wstring(L"SOFTWARE\\Classes\\CLSID\\") + kCategory + L"\\Instance\\" + kClsid);
        deleteRegKey(std::wstring(L"SOFTWARE\\Classes\\WOW6432Node\\CLSID\\") + kCategory + L"\\Instance\\" + kClsid);
        removeTargetDirectory();
        emitLine(L"ERROR: Could not register the virtual camera (regsvr32 64-bit=" + std::to_wstring(code64) +
                 L", 32-bit=" + std::to_wstring(code32) + L"; DirectShow 64-bit=" + (after.directShow64 ? L"yes" : L"no") +
                 L", 32-bit=" + (after.directShow32 ? L"yes" : L"no") + L").");
        emitLine(L"Make sure no OBS process is locking the filter and run as Administrator.");
        return 1;
    }
    emitLine(L"Virtual camera installed and registered at " + target);
    emitLine(L"  " + dst64);
    emitLine(L"  " + dst32);
    return 0;
}

int doUninstall() {
    Status before = readStatus();
    const std::wstring target = targetDir();
    if (!before.installed && !before.dll64Exists && !before.dll32Exists && !dirExists(target)) {
        emitLine(L"Virtual camera is not installed.");
        return 0;
    }
    if (before.dll64Exists) runRegsvr32(false, before.dll64, true);
    if (before.dll32Exists) runRegsvr32(true, before.dll32, true);
    deleteRegKey(std::wstring(L"SOFTWARE\\Classes\\CLSID\\") + kClsid);
    deleteRegKey(std::wstring(L"SOFTWARE\\Classes\\WOW6432Node\\CLSID\\") + kClsid);
    deleteRegKey(std::wstring(L"SOFTWARE\\Classes\\CLSID\\") + kCategory + L"\\Instance\\" + kClsid);
    deleteRegKey(std::wstring(L"SOFTWARE\\Classes\\WOW6432Node\\CLSID\\") + kCategory + L"\\Instance\\" + kClsid);
    removeTargetDirectory();
    Status after = readStatus();
    if (after.installed || after.dll64Exists || after.dll32Exists) {
        emitLine(L"ERROR: The virtual camera is still registered: " + after.dll64 + L" " + after.dll32);
        return 1;
    }
    emitLine(L"Virtual camera unregistered and removed.");
    return 0;
}

int elevateAndRun(const std::wstring &action) {
    wchar_t tempDir[MAX_PATH];
    wchar_t tempFile[MAX_PATH];
    if (GetTempPathW(MAX_PATH, tempDir) == 0) return 1;
    swprintf(tempFile, MAX_PATH, L"%lsidletone-vcam-%lu.txt", tempDir, GetCurrentProcessId());
    DeleteFileW(tempFile);
    std::wstring params = action + L" --result " + quoteArg(tempFile);
    SHELLEXECUTEINFOW sei = {};
    sei.cbSize = sizeof(sei);
    sei.fMask = SEE_MASK_NOCLOSEPROCESS | SEE_MASK_NOASYNC;
    sei.lpVerb = L"runas";
    sei.lpFile = exePath().c_str();
    sei.lpParameters = params.c_str();
    sei.nShow = SW_HIDE;
    if (!ShellExecuteExW(&sei)) {
        DWORD err = GetLastError();
        if (err == ERROR_CANCELLED) {
            emitLine(L"ERROR: Administrator rights are required. The UAC prompt was cancelled.");
        } else {
            emitLine(L"ERROR: Administrator rights are required, and the UAC prompt could not be shown (error " +
                     std::to_wstring(err) + L"). Run install-vcam.cmd as Administrator.");
        }
        return 5;
    }
    DWORD exitCode = 1;
    if (sei.hProcess) {
        WaitForSingleObject(sei.hProcess, 60000);
        GetExitCodeProcess(sei.hProcess, &exitCode);
        CloseHandle(sei.hProcess);
    }
    HANDLE h = CreateFileW(tempFile, GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, nullptr,
                           OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, nullptr);
    if (h != INVALID_HANDLE_VALUE) {
        char buf[8192];
        DWORD got = 0;
        while (ReadFile(h, buf, sizeof(buf), &got, nullptr) && got > 0) {
            fwrite(buf, 1, got, stdout);
        }
        fflush(stdout);
        CloseHandle(h);
    }
    DeleteFileW(tempFile);
    return static_cast<int>(exitCode);
}

} // namespace

int wmain(int argc, wchar_t **argv) {
    std::wstring action = argc > 1 ? argv[1] : L"status";
    bool json = false;
    bool elevate = false;
    for (int i = 2; i < argc; ++i) {
        std::wstring arg = argv[i];
        if (arg == L"--json") json = true;
        else if (arg == L"--elevate") elevate = true;
        else if (arg == L"--result" && i + 1 < argc) g_resultPath = argv[++i];
    }
    if (!g_resultPath.empty()) DeleteFileW(g_resultPath.c_str());

    if (action == L"status") return doStatus(json);
    const bool needsAdmin = (action == L"install" || action == L"uninstall");
    if (!needsAdmin) {
        emitLine(L"Usage: camera-fx-vcam-setup.exe status [--json] | install [--elevate] | uninstall [--elevate]");
        return 2;
    }
    if (!isAdmin()) {
        if (elevate) return elevateAndRun(action);
        if (action == L"install") {
            emitLine(L"ERROR: Administrator rights are required to register the virtual camera filter (HKLM and DirectShow registration). Run install-vcam.cmd (asks for UAC) or run this command as Administrator.");
        } else {
            emitLine(L"ERROR: Administrator rights are required to remove the virtual camera filter. Run uninstall-vcam.cmd (asks for UAC) or run this command as Administrator.");
        }
        return 5;
    }
    return action == L"install" ? doInstall() : doUninstall();
}
