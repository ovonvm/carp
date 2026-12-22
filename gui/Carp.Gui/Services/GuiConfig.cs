using System.IO;
using System.Text.Json;

namespace Carp.Gui.Services;

/// <summary>
/// GUI 配置。目录固定布局：Carp.exe 旁边是
/// <c>date\</c>（核心数据）、<c>conf\</c>（gui.json、日志、运行文件、临时文件、备份）、
/// <c>core\</c>（释放的 carp-core.exe）。所有文件都留在程序目录内，不跑到用户目录或系统临时目录；
/// 程序目录不可写时应由用户把整个目录移动到可写位置。
/// </summary>
public sealed class GuiConfig
{
    public string CorePath { get; set; } = "";
    public int Port { get; set; } = 50011;
    public string DataDir { get; set; } = "";
    public string Profile { get; set; } = "low";
    public string LogLevel { get; set; } = "info";
    public bool CookieSecure { get; set; }
    public bool AutoStart { get; set; }

    /// <summary>最近一次备份的输出目录（下次选择目录时的初始位置）。</summary>
    public string LastBackupDir { get; set; } = "";

    /// <summary>最近一次备份生成的 zip 完整路径。</summary>
    public string LastBackupPath { get; set; } = "";

    /// <summary>最近一次备份完成时间（yyyy-MM-dd HH:mm）。</summary>
    public string LastBackupTime { get; set; } = "";

    private static readonly JsonSerializerOptions JsonOptions = new() { WriteIndented = true };

    /// <summary>Carp 程序（GUI exe）所在目录；其下固定有 date\、conf\、core\。</summary>
    public static string ExeDir => Path.TrimEndingDirectorySeparator(AppContext.BaseDirectory);

    /// <summary>conf 目录：gui.json、日志、运行文件、临时文件、备份。</summary>
    public static string ConfDir => Path.Combine(ExeDir, "conf");

    public static string ConfigPath => Path.Combine(ConfDir, "gui.json");

    /// <summary>日志目录：&lt;exe&gt;\conf\logs。</summary>
    public static string LogDir => Path.Combine(ConfDir, "logs");

    /// <summary>运行文件目录（pid、锁等）：&lt;exe&gt;\conf\run。</summary>
    public static string RunDir => Path.Combine(ConfDir, "run");

    /// <summary>临时文件目录：&lt;exe&gt;\conf\tmp。</summary>
    public static string TempDir => Path.Combine(ConfDir, "tmp");

    /// <summary>默认数据目录：&lt;exe&gt;\date。</summary>
    public static string DefaultDataDir => Path.Combine(ExeDir, "date");

    /// <summary>
    /// 内嵌核心的释放目录：&lt;exe&gt;\core。
    /// </summary>
    public static string CoreDir => Path.Combine(ExeDir, "core");

    /// <summary>没有记住上次备份位置时的默认备份目录。</summary>
    public static string BackupFallbackDir => Path.Combine(ConfDir, "backups");

    public static GuiConfig Load()
    {
        try
        {
            if (File.Exists(ConfigPath))
            {
                var cfg = JsonSerializer.Deserialize<GuiConfig>(File.ReadAllText(ConfigPath), JsonOptions);
                if (cfg != null)
                {
                    cfg.Normalize();
                    return cfg;
                }
            }
        }
        catch
        {
            // 配置损坏时保留一份副本再回退默认值，避免用户的数据目录设置被静默丢弃。
            try
            {
                File.Copy(ConfigPath, ConfigPath + ".corrupt", overwrite: true);
            }
            catch
            {
                // 备份失败不影响启动。
            }
        }
        var fresh = new GuiConfig();
        fresh.Normalize();
        try
        {
            // 首次运行就把默认配置落盘：关于页里的 conf\gui.json 真实存在，用户也能直接改。
            fresh.Save();
        }
        catch
        {
            // 写不了配置不影响启动，下次保存设置时再写。
        }
        return fresh;
    }

    public void Normalize()
    {
        if (string.IsNullOrWhiteSpace(DataDir))
        {
            DataDir = DefaultDataDir;
        }
        else
        {
            // 2.4.0 及以前的默认目录是 data；移动整个目录升级时改到新的 date。
            var trimmed = DataDir.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
            var oldDefault = Path.Combine(ExeDir, "data");
            if (string.Equals(trimmed, oldDefault, StringComparison.OrdinalIgnoreCase))
            {
                DataDir = DefaultDataDir;
            }
        }
        DataDir = DataDir.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
        // "D:\" trims to "D:", which is a drive-relative path, not a root.
        if (DataDir.Length == 2 && DataDir[1] == ':')
        {
            DataDir += Path.DirectorySeparatorChar;
        }
        if (string.IsNullOrWhiteSpace(DataDir))
        {
            DataDir = DefaultDataDir;
        }
        if (Port is < 1 or > 65535)
        {
            Port = 50011;
        }
        if (!string.Equals(Profile, "low", StringComparison.OrdinalIgnoreCase) &&
            !string.Equals(Profile, "high", StringComparison.OrdinalIgnoreCase))
        {
            Profile = "low";
        }
        Profile = Profile.ToLowerInvariant();
        if (LogLevel is not ("debug" or "info" or "warn" or "error"))
        {
            LogLevel = "info";
        }
        if (string.IsNullOrWhiteSpace(LastBackupDir))
        {
            LastBackupDir = "";
        }
    }

    public void Save()
    {
        Directory.CreateDirectory(ConfDir);
        // Write to a sibling file first: a crash mid-write must not leave a
        // truncated gui.json that the next start would silently treat as default.
        var tmp = ConfigPath + ".tmp";
        File.WriteAllText(tmp, JsonSerializer.Serialize(this, JsonOptions));
        if (File.Exists(ConfigPath))
        {
            File.Replace(tmp, ConfigPath, null, ignoreMetadataErrors: true);
        }
        else
        {
            File.Move(tmp, ConfigPath);
        }
    }
}
