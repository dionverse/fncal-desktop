using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;

// A tiny native notification-area host for FnCal Desktop. It talks to the main
// process over stdin/stdout and owns one Shell_NotifyIcon entry directly. The
// direct API path lets us log registration failures instead of relying on a
// WinForms wrapper that silently ignores them on newer Windows 11 shells.
// Commands emitted on stdout: ready, error <code>, toggle, refresh, settings,
// pin, startup, web, quit. Commands accepted on stdin: state ..., notify ...,
// quit.
internal static class TrayHost
{
    private const uint NIM_ADD = 0;
    private const uint NIM_MODIFY = 1;
    private const uint NIM_DELETE = 2;
    private const uint NIF_MESSAGE = 0x01;
    private const uint NIF_ICON = 0x02;
    private const uint NIF_TIP = 0x04;
    private const uint NIF_INFO = 0x10;
    private const uint NIF_SHOWTIP = 0x80;
    private const uint NIIF_INFO = 0x01;
    private const uint TRAY_ICON_ID = 1;
    private const uint WM_APP = 0x8000;
    private const uint WM_TRAYICON = WM_APP + 1;
    private const uint WM_RUN = WM_APP + 2;
    private const int WM_LBUTTONUP = 0x0202;
    private const int WM_LBUTTONDBLCLK = 0x0203;
    private const int WM_RBUTTONUP = 0x0205;
    private const int WM_CONTEXTMENU = 0x007B;
    private const int WM_DPICHANGED = 0x02E0;
    private const uint MONITOR_DEFAULTTONEAREST = 2;
    private const int MDT_EFFECTIVE_DPI = 0;
    private const float BaseMenuEmPixels = 12f;
    private static readonly IntPtr FLAGS_ICON = new IntPtr(NIF_MESSAGE | NIF_ICON | NIF_TIP | NIF_SHOWTIP);

    private static Stream embeddedIconStream;
    private static StreamWriter stdoutWriter;
    private static Icon trayIcon;
    private static TrayWindow trayWindow;
    private static ContextMenuStrip menu;
    private static ApplicationContext context;
    private static uint taskbarCreatedMessage;
    private static System.Windows.Forms.Timer retryTimer;
    private static bool registered;
    private static bool readyEmitted;
    private static int lastRegistrationError = -1;
    private static long lastToggleTick;
    private static ToolStripMenuItem toggleItem;
    private static ToolStripMenuItem refreshItem;
    private static ToolStripMenuItem settingsItem;
    private static ToolStripMenuItem pinItem;
    private static ToolStripMenuItem lockItem;
    private static ToolStripMenuItem startupItem;
    private static ToolStripMenuItem webItem;
    private static ToolStripMenuItem quitItem;
    private static Font menuRegularFont;
    private static Font menuBoldFont;
    private static int menuDpi = 96;
    private static float menuBaseEmPixels = BaseMenuEmPixels;
    private static readonly MethodInfo MenuResetScaling = typeof(ToolStripDropDownMenu).GetMethod(
        "ResetScaling", BindingFlags.Instance | BindingFlags.NonPublic);

    [StructLayout(LayoutKind.Sequential)]
    private struct POINT
    {
        public int X;
        public int Y;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct NOTIFYICONDATAW
    {
        public uint cbSize;
        public IntPtr hWnd;
        public uint uID;
        public uint uFlags;
        public uint uCallbackMessage;
        public IntPtr hIcon;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)]
        public string szTip;
        public uint dwState;
        public uint dwStateMask;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 256)]
        public string szInfo;
        public uint uVersion;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 64)]
        public string szInfoTitle;
        public uint dwInfoFlags;
        public Guid guidItem;
        public IntPtr hBalloonIcon;
    }

    [DllImport("shell32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool Shell_NotifyIconW(uint message, ref NOTIFYICONDATAW data);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern uint RegisterWindowMessageW(string message);

    [DllImport("user32.dll")]
    private static extern bool SetForegroundWindow(IntPtr window);

    [DllImport("user32.dll", EntryPoint = "PostMessageW")]
    private static extern bool PostMessageW(IntPtr window, uint message, IntPtr wParam, IntPtr lParam);

    [DllImport("user32.dll")]
    private static extern IntPtr MonitorFromPoint(POINT point, uint flags);

    [DllImport("shcore.dll")]
    private static extern int GetDpiForMonitor(IntPtr monitor, int dpiType, out uint dpiX, out uint dpiY);

    [DllImport("user32.dll")]
    private static extern uint GetDpiForWindow(IntPtr window);

    private static readonly Queue<Action> uiQueue = new Queue<Action>();

    // ContextMenuStrip is a top-level WinForms popup. When the helper is
    // PerMonitorV2 the OS renders it at native pixels, so its font, padding,
    // image margin and separators must be rescaled explicitly whenever the
    // menu opens on (or moves to) a monitor with a different DPI.
    private sealed class DpiAwareContextMenuStrip : ContextMenuStrip
    {
        protected override void WndProc(ref Message message)
        {
            if (message.Msg == WM_DPICHANGED)
            {
                int dpi = (int)((long)message.WParam & 0xFFFF);
                ApplyMenuDpi(dpi);
                PositionMenuAtCursor();
                message.Result = IntPtr.Zero;
                return;
            }
            base.WndProc(ref message);
        }
    }

    private sealed class DpiAwareMenuRenderer : ToolStripProfessionalRenderer
    {
        protected override void OnRenderItemCheck(ToolStripItemImageRenderEventArgs e)
        {
            if (e.Item == null || e.Graphics == null) return;
            float scale = Math.Max(1, menuDpi) / 96f;
            int boxSize = Math.Max(10, (int)Math.Round(13f * scale, MidpointRounding.AwayFromZero));
            int x = e.ImageRectangle.X + (e.ImageRectangle.Width - boxSize) / 2;
            int y = (e.Item.Bounds.Height - boxSize) / 2;
            Rectangle box = new Rectangle(x, y, boxSize, boxSize);
            int border = Math.Max(1, (int)Math.Round(scale));
            Graphics g = e.Graphics;
            Color fillColor = Color.FromArgb(181, 215, 243);
            Color borderColor = Color.FromArgb(0, 120, 215);
            using (SolidBrush fill = new SolidBrush(fillColor))
                g.FillRectangle(fill, box);
            using (SolidBrush edge = new SolidBrush(borderColor))
            {
                g.FillRectangle(edge, box.Left, box.Top, box.Width, border);
                g.FillRectangle(edge, box.Left, box.Bottom - border, box.Width, border);
                g.FillRectangle(edge, box.Left, box.Top, border, box.Height);
                g.FillRectangle(edge, box.Right - border, box.Top, border, box.Height);
            }
            SmoothingMode oldSmoothing = g.SmoothingMode;
            g.SmoothingMode = SmoothingMode.AntiAlias;
            float penWidth = Math.Max(1.4f, (float)Math.Round(1.6f * scale, 1));
            using (Pen checkPen = new Pen(Color.Black, penWidth))
            {
                checkPen.StartCap = LineCap.Round;
                checkPen.EndCap = LineCap.Round;
                checkPen.LineJoin = LineJoin.Round;
                PointF[] points = new PointF[]
                {
                    new PointF(box.Left + box.Width * 0.27f, box.Top + box.Height * 0.52f),
                    new PointF(box.Left + box.Width * 0.44f, box.Top + box.Height * 0.69f),
                    new PointF(box.Left + box.Width * 0.74f, box.Top + box.Height * 0.34f),
                };
                g.DrawLines(checkPen, points);
            }
            g.SmoothingMode = oldSmoothing;
        }
    }

    private sealed class TrayWindow : NativeWindow
    {
        protected override void WndProc(ref Message message)
        {
            if (message.Msg == (int)WM_RUN)
            {
                DrainUiQueue();
                return;
            }
            if (message.Msg == (int)WM_TRAYICON)
            {
                int mouseMessage = unchecked((int)(long)message.LParam) & 0xFFFF;
                if (mouseMessage == WM_LBUTTONUP)
                {
                    // A double click delivers two button-up messages; debounce
                    // them into a single show/hide toggle.
                    int now = Environment.TickCount;
                    if (unchecked(now - (int)lastToggleTick) > 350)
                    {
                        lastToggleTick = now;
                        Emit("toggle");
                    }
                }
                else if (mouseMessage == WM_RBUTTONUP || mouseMessage == WM_CONTEXTMENU)
                {
                    ShowMenu();
                }
                return;
            }
            if (taskbarCreatedMessage != 0 && (uint)message.Msg == taskbarCreatedMessage)
            {
                Trace("taskbar created, re-registering");
                registered = false;
                TryRegisterIcon();
            }
            base.WndProc(ref message);
        }
    }

    private static void Trace(string message)
    {
        var path = Environment.GetEnvironmentVariable("FNCAL_TRAY_DEBUG_LOG");
        if (string.IsNullOrEmpty(path)) return;
        try { File.AppendAllText(path, DateTime.Now.ToString("HH:mm:ss.fff") + " " + message + Environment.NewLine); }
        catch { }
    }

    private static void Emit(string command)
    {
        Trace("emit " + command);
        try
        {
            // The parent speaks UTF-8 over the pipes; the console code page
            // would otherwise mangle non-ASCII balloon titles.
            TextWriter writer = stdoutWriter ?? Console.Out;
            writer.WriteLine(command);
            writer.Flush();
        }
        catch
        {
            // The parent has gone away; the stdin reader will finish the helper.
        }
    }

    private static NOTIFYICONDATAW CreateIconData()
    {
        var data = new NOTIFYICONDATAW();
        data.cbSize = (uint)Marshal.SizeOf(typeof(NOTIFYICONDATAW));
        data.hWnd = trayWindow.Handle;
        data.uID = TRAY_ICON_ID;
        data.uFlags = NIF_MESSAGE | NIF_ICON | NIF_TIP | NIF_SHOWTIP;
        data.uCallbackMessage = WM_TRAYICON;
        data.hIcon = trayIcon.Handle;
        data.szTip = "FnCal Desktop";
        data.szInfo = "";
        data.szInfoTitle = "";
        return data;
    }

    private static bool TryRegisterIcon()
    {
        var data = CreateIconData();
        bool added = Shell_NotifyIconW(NIM_ADD, ref data);
        int addError = Marshal.GetLastWin32Error();
        bool ready = added;
        if (!added)
        {
            ready = Shell_NotifyIconW(NIM_MODIFY, ref data);
            addError = ready ? 0 : Marshal.GetLastWin32Error();
        }
        registered = ready;
        if (ready)
        {
            if (!readyEmitted)
            {
                readyEmitted = true;
                Trace("registration ready=True added=" + added + " error=0 hwnd=" + trayWindow.Handle + " hicon=" + trayIcon.Handle + " size=" + data.cbSize);
                Emit("ready");
            }
            lastRegistrationError = 0;
        }
        else if (addError != lastRegistrationError)
        {
            lastRegistrationError = addError;
            Trace("registration ready=False added=" + added + " error=" + addError + " hwnd=" + trayWindow.Handle + " hicon=" + trayIcon.Handle + " size=" + data.cbSize);
            Emit("error " + addError);
        }
        return ready;
    }

    private static void ShowBalloon(string title, string text)
    {
        if (!registered) return;
        try
        {
            var data = CreateIconData();
            data.uFlags = NIF_INFO;
            data.szInfoTitle = Truncate(title, 63);
            data.szInfo = Truncate(text, 255);
            data.dwInfoFlags = NIIF_INFO;
            Shell_NotifyIconW(NIM_MODIFY, ref data);
        }
        catch (Exception error)
        {
            Trace("balloon failed " + error.Message);
        }
    }

    private static string Truncate(string value, int max)
    {
        if (string.IsNullOrEmpty(value)) return "";
        return value.Length <= max ? value : value.Substring(0, max);
    }

    private static void ApplyState(string payload)
    {
        bool visible = true;
        bool pinned = false;
        bool locked = false;
        bool startup = false;
        bool configured = true;
        bool web = true;
        foreach (string token in (payload ?? "").Split(new char[] { ' ' }, StringSplitOptions.RemoveEmptyEntries))
        {
            int eq = token.IndexOf('=');
            if (eq <= 0) continue;
            string key = token.Substring(0, eq).ToLowerInvariant();
            string value = token.Substring(eq + 1);
            if (key == "visible") visible = value == "1" || value.Equals("true", StringComparison.OrdinalIgnoreCase);
            else if (key == "pinned") pinned = value == "1";
            else if (key == "locked") locked = value == "1";
            else if (key == "startup") startup = value == "1";
            else if (key == "configured") configured = value == "1";
            else if (key == "web") web = value == "1";
        }
        if (toggleItem != null)
        {
            toggleItem.Text = visible ? "隐藏到托盘" : "显示小部件";
        }
        if (refreshItem != null) refreshItem.Enabled = true;
        if (settingsItem != null) settingsItem.Enabled = true;
        if (pinItem != null) { pinItem.Checked = pinned; pinItem.Enabled = configured; }
        if (lockItem != null) { lockItem.Checked = locked; lockItem.Enabled = true; }
        if (startupItem != null) { startupItem.Checked = startup; startupItem.Enabled = configured; }
        if (webItem != null) webItem.Enabled = web;
    }

    private static void HandleStdinLine(string line)
    {
        string text = (line ?? "").Trim();
        Trace("stdin " + text);
        if (text.Length == 0) return;
        if (text == "quit")
        {
            RunOnUi(() => context.ExitThread());
            return;
        }
        string command = text;
        string argument = "";
        int space = text.IndexOf(' ');
        if (space > 0)
        {
            command = text.Substring(0, space);
            argument = text.Substring(space + 1);
        }
        if (command == "state")
        {
            RunOnUi(() => ApplyState(argument));
        }
        else if (command == "notify")
        {
            int bar = argument.IndexOf('|');
            string title = bar >= 0 ? argument.Substring(0, bar) : "FnCal Desktop";
            string body = bar >= 0 ? argument.Substring(bar + 1) : argument;
            RunOnUi(() => ShowBalloon(title, body));
        }
    }

    private static void RunOnUi(Action action)
    {
        try
        {
            if (trayWindow == null || trayWindow.Handle == IntPtr.Zero) return;
            lock (uiQueue) uiQueue.Enqueue(action);
            if (!PostMessageW(trayWindow.Handle, WM_RUN, IntPtr.Zero, IntPtr.Zero))
            {
                Trace("ui post failed");
            }
        }
        catch (Exception error)
        {
            Trace("ui invoke failed " + error.Message);
        }
    }

    private static void DrainUiQueue()
    {
        while (true)
        {
            Action next = null;
            lock (uiQueue)
            {
                if (uiQueue.Count > 0) next = uiQueue.Dequeue();
            }
            if (next == null) return;
            try { next(); }
            catch (Exception error) { Trace("ui action failed " + error.Message); }
        }
    }

    private static int GetDpiForPoint(Point point)
    {
        try
        {
            IntPtr monitor = MonitorFromPoint(new POINT { X = point.X, Y = point.Y }, MONITOR_DEFAULTTONEAREST);
            if (monitor != IntPtr.Zero)
            {
                uint dpiX, dpiY;
                if (GetDpiForMonitor(monitor, MDT_EFFECTIVE_DPI, out dpiX, out dpiY) == 0 && dpiX >= 72 && dpiX <= 768) return (int)dpiX;
            }
        }
        catch { }
        try
        {
            if (trayWindow != null && trayWindow.Handle != IntPtr.Zero)
            {
                uint dpi = GetDpiForWindow(trayWindow.Handle);
                if (dpi >= 72 && dpi <= 768) return (int)dpi;
            }
        }
        catch { }
        return 96;
    }

    private static int ScalePx(int logicalPixels, float scale)
    {
        return (int)Math.Round(logicalPixels * scale, MidpointRounding.AwayFromZero);
    }

    private static void ApplyMenuDpi(int dpi)
    {
        if (menu == null) return;
        if (dpi < 72) dpi = 96;
        if (dpi > 768) dpi = 768;
        if (dpi == menuDpi && menuRegularFont != null && menuBoldFont != null) return;
        menuDpi = dpi;
        float scale = dpi / 96f;
        FontFamily family = menu.Font.FontFamily;
        Font regular = new Font(family, Math.Max(1f, menuBaseEmPixels * scale), FontStyle.Regular, GraphicsUnit.Pixel);
        Font bold = new Font(family, Math.Max(1f, menuBaseEmPixels * scale), FontStyle.Bold, GraphicsUnit.Pixel);
        menu.SuspendLayout();
        try
        {
            if (MenuResetScaling != null)
            {
                try { MenuResetScaling.Invoke(menu, new object[] { dpi }); }
                catch { }
            }
            menu.Font = regular;
            if (toggleItem != null) toggleItem.Font = bold;
            int imageSize = Math.Max(16, ScalePx(16, scale));
            menu.ImageScalingSize = new Size(imageSize, imageSize);
            foreach (ToolStripItem item in menu.Items)
            {
                ToolStripSeparator separator = item as ToolStripSeparator;
                if (separator != null)
                {
                    separator.AutoSize = false;
                    separator.Height = Math.Max(2, ScalePx(6, scale));
                    continue;
                }
                ToolStripMenuItem menuItem = item as ToolStripMenuItem;
                if (menuItem != null)
                {
                    int itemPadding = Math.Max(1, (int)Math.Ceiling(scale));
                    menuItem.Padding = new Padding(0, itemPadding, 0, itemPadding);
                }
            }
        }
        finally
        {
            menu.ResumeLayout(true);
        }
        Font oldRegular = menuRegularFont;
        Font oldBold = menuBoldFont;
        menuRegularFont = regular;
        menuBoldFont = bold;
        if (oldRegular != null) oldRegular.Dispose();
        if (oldBold != null) oldBold.Dispose();
        menu.PerformLayout();
        menu.Invalidate();
    }

    private static void PositionMenuAtCursor()
    {
        if (menu == null || !menu.Visible) return;
        Point cursor = Cursor.Position;
        Rectangle work = Screen.FromPoint(cursor).WorkingArea;
        Size size = menu.GetPreferredSize(Size.Empty);
        if (size.Width <= 0 || size.Height <= 0) size = menu.Size;
        int x = cursor.X;
        int y = cursor.Y;
        if (x + size.Width > work.Right) x = work.Right - size.Width;
        if (y + size.Height > work.Bottom) y = work.Bottom - size.Height;
        if (x < work.Left) x = work.Left;
        if (y < work.Top) y = work.Top;
        menu.Bounds = new Rectangle(x, y, size.Width, size.Height);
    }

    private static void ShowMenu()
    {
        try
        {
            Point cursor = Cursor.Position;
            ApplyMenuDpi(GetDpiForPoint(cursor));
            SetForegroundWindow(trayWindow.Handle);
            menu.Show(cursor);
        }
        catch (Exception error)
        {
            Trace("menu failed " + error.Message);
        }
    }

    private static ToolStripMenuItem AddItem(string text, EventHandler handler)
    {
        var item = new ToolStripMenuItem(text, null, handler);
        menu.Items.Add(item);
        return item;
    }

    [STAThread]
    private static int Main(string[] args)
    {
        Trace("start args=" + string.Join(" ", args));
        int parentPid = 0;
        for (int i = 0; i + 1 < args.Length; i++)
        {
            if (args[i] == "--parent") int.TryParse(args[i + 1], out parentPid);
        }

        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        stdoutWriter = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false)) { AutoFlush = true };
        trayIcon = LoadIcon();
        Trace("icon " + trayIcon.Width + "x" + trayIcon.Height + " handle=" + trayIcon.Handle);
        context = new ApplicationContext();
        menu = new DpiAwareContextMenuStrip();
        menu.Renderer = new DpiAwareMenuRenderer();
        try
        {
            float points = menu.Font.SizeInPoints;
            if (points > 0) menuBaseEmPixels = (float)Math.Round(points * 96f / 72f, 2);
        }
        catch { }
        toggleItem = AddItem("隐藏到托盘", (sender, eventArgs) => Emit("toggle"));
        toggleItem.Font = new Font(toggleItem.Font, FontStyle.Bold);
        refreshItem = AddItem("立即刷新", (sender, eventArgs) => Emit("refresh"));
        menu.Items.Add(new ToolStripSeparator());
        settingsItem = AddItem("连接与设置…", (sender, eventArgs) => Emit("settings"));
        pinItem = AddItem("窗口置顶", (sender, eventArgs) => Emit("pin"));
        lockItem = AddItem("锁定位置", (sender, eventArgs) => Emit("lock"));
        startupItem = AddItem("开机自动启动", (sender, eventArgs) => Emit("startup"));
        webItem = AddItem("打开 FnCal 网页", (sender, eventArgs) => Emit("web"));
        menu.Items.Add(new ToolStripSeparator());
        quitItem = AddItem("退出 FnCal Desktop", (sender, eventArgs) =>
        {
            Emit("quit");
            context.ExitThread();
        });
        menu.Opening += (sender, eventArgs) =>
        {
            // The main process pushes fresh state whenever it changes; also ask
            // for a refresh right before the menu appears so it can never be stale.
            Emit("state-request");
        };

        taskbarCreatedMessage = RegisterWindowMessageW("TaskbarCreated");
        trayWindow = new TrayWindow();
        var createParams = new CreateParams();
        createParams.Caption = "FnCalTrayHostWindow";
        createParams.Style = 0;
        createParams.ExStyle = 0;
        createParams.Parent = IntPtr.Zero;
        trayWindow.CreateHandle(createParams);
        Trace("window handle=" + trayWindow.Handle);
        TryRegisterIcon();
        retryTimer = new System.Windows.Forms.Timer { Interval = 2000 };
        retryTimer.Tick += (sender, eventArgs) =>
        {
            if (!registered) TryRegisterIcon();
        };
        retryTimer.Start();

        if (Array.IndexOf(args, "--stay") < 0)
        {
            var reader = new Thread(() =>
            {
                try
                {
                    var stdin = new StreamReader(Console.OpenStandardInput(), new UTF8Encoding(false));
                    string line;
                    while ((line = stdin.ReadLine()) != null)
                    {
                        string trimmed = line.Trim();
                        if (trimmed.Length == 0) continue;
                        HandleStdinLine(trimmed);
                        if (trimmed == "quit") return;
                    }
                }
                catch
                {
                    // Treat a broken pipe like EOF.
                    Trace("stdin exception");
                }
                Trace("stdin eof");
                context.ExitThread();
            });
            reader.IsBackground = true;
            reader.Start();
        }

        try
        {
            Trace("run message loop");
            Application.Run(context);
        }
        catch (Exception error)
        {
            Trace("run failed " + error);
        }
        finally
        {
            Trace("cleanup");
            if (retryTimer != null)
            {
                retryTimer.Stop();
                retryTimer.Dispose();
            }
            try
            {
                if (trayWindow != null && trayWindow.Handle != IntPtr.Zero)
                {
                    var data = CreateIconData();
                    Shell_NotifyIconW(NIM_DELETE, ref data);
                    trayWindow.DestroyHandle();
                }
            }
            catch (Exception error) { Trace("cleanup icon failed " + error.Message); }
            if (menu != null) menu.Dispose();
            if (menuRegularFont != null) menuRegularFont.Dispose();
            if (menuBoldFont != null) menuBoldFont.Dispose();
            if (trayIcon != null) trayIcon.Dispose();
        }
        return 0;
    }

    private static Icon LoadIcon()
    {
        string baseDir = Path.GetDirectoryName(Application.ExecutablePath);
        int iconSize = 0;
        try { iconSize = Math.Max(16, SystemInformation.SmallIconSize.Width); }
        catch { }
        foreach (string candidate in new string[] {
            Path.Combine(baseDir, "icon.ico"),
            Path.Combine(baseDir, "assets", "icon.ico"),
            Path.Combine(baseDir, "..", "assets", "icon.ico"),
        })
        {
            try
            {
                if (File.Exists(candidate)) return iconSize > 0 ? new Icon(candidate, iconSize, iconSize) : new Icon(candidate);
            }
            catch (Exception error)
            {
                Trace("file icon failed: " + candidate + ": " + error.Message);
            }
        }
        // The .ico is embedded as a managed resource by the portable build.
        try
        {
            using (Stream resource = Assembly.GetExecutingAssembly().GetManifestResourceStream("FnCalTray.ico"))
            {
                if (resource != null)
                {
                    var memory = new MemoryStream();
                    resource.CopyTo(memory);
                    memory.Position = 0;
                    embeddedIconStream = memory;
                    return iconSize > 0 ? new Icon(embeddedIconStream, iconSize, iconSize) : new Icon(embeddedIconStream);
                }
            }
        }
        catch (Exception error)
        {
            Trace("embedded icon failed: " + error.Message);
        }
        return (Icon)SystemIcons.Application.Clone();
    }
}
