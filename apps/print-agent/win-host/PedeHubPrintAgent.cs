using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.IO;
using System.IO.Pipes;
using System.Linq;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;

namespace PedeHubPrintAgentHost
{
    internal static class NativeMethods
    {
        [DllImport("user32.dll", SetLastError = true)]
        internal static extern bool DestroyIcon(IntPtr hIcon);
    }

    internal enum TrayBadgeTone
    {
        Gray,
        Green,
        Yellow,
        Red
    }

    public sealed class AgentSettingsData
    {
        public string apiBaseUrl { get; set; }
        public string protectedToken { get; set; }
    }

    public sealed class AgentStatusData
    {
        public string stateCode { get; set; }
        public string status { get; set; }
        public string message { get; set; }
        public string updatedAt { get; set; }
        public string apiBaseUrl { get; set; }
        public int consecutiveFailures { get; set; }
        public string lastSuccessAt { get; set; }
        public string tenantName { get; set; }
        public string storeName { get; set; }
        public string agentName { get; set; }
        public string[] printersDetected { get; set; }
    }

    public sealed class EvaluatedUiState
    {
        public string ToneName { get; set; }
        public string Code { get; set; }
        public string Label { get; set; }
        public string Detail { get; set; }
    }

    public static class AgentUiStateEvaluator
    {
        public static EvaluatedUiState Evaluate(
            bool hasPairing,
            bool workerAlive,
            DateTimeOffset workerStartedAtUtc,
            string startupError,
            bool stopping,
            AgentStatusData state,
            DateTimeOffset nowUtc)
        {
            if (!hasPairing)
            {
                return new EvaluatedUiState
                {
                    ToneName = "Gray",
                    Code = "unpaired",
                    Label = "Pareamento pendente",
                    Detail = "Clique em Configurar agente e cole o token do painel PedeHub."
                };
            }

            if (!workerAlive)
            {
                if (!string.IsNullOrWhiteSpace(startupError))
                {
                    return new EvaluatedUiState
                    {
                        ToneName = "Red",
                        Code = "startup_error",
                        Label = "Erro ao iniciar",
                        Detail = startupError
                    };
                }
                if (stopping)
                {
                    return new EvaluatedUiState
                    {
                        ToneName = "Gray",
                        Code = "stopping",
                        Label = "Encerrando",
                        Detail = "Encerrando agente de impressão."
                    };
                }
                return new EvaluatedUiState
                {
                    ToneName = "Yellow",
                    Code = "reconnecting",
                    Label = "Reconectando",
                    Detail = "Worker inativo; aguardando reinicialização."
                };
            }

            if (state == null || string.IsNullOrWhiteSpace(state.updatedAt))
            {
                return new EvaluatedUiState
                {
                    ToneName = "Gray",
                    Code = "starting",
                    Label = "Iniciando",
                    Detail = "Aguardando primeira confirmação desta execução."
                };
            }

            DateTimeOffset updated;
            if (!DateTimeOffset.TryParse(state.updatedAt, out updated))
            {
                return new EvaluatedUiState
                {
                    ToneName = "Gray",
                    Code = "starting",
                    Label = "Iniciando",
                    Detail = "Aguardando primeira confirmação desta execução."
                };
            }

            DateTimeOffset updatedUtc = updated.ToUniversalTime();
            if (workerStartedAtUtc > DateTimeOffset.MinValue && updatedUtc < workerStartedAtUtc.AddSeconds(-2))
            {
                return new EvaluatedUiState
                {
                    ToneName = "Gray",
                    Code = "starting",
                    Label = "Iniciando",
                    Detail = "Aguardando confirmação autenticada desta execução."
                };
            }

            double ageSeconds = (nowUtc.ToUniversalTime() - updatedUtc).TotalSeconds;
            if (ageSeconds > 45)
            {
                return new EvaluatedUiState
                {
                    ToneName = "Yellow",
                    Code = "reconnecting",
                    Label = "Reconectando",
                    Detail = "Sem atualização recente do worker."
                };
            }

            string code = state.stateCode ?? "starting";
            string label = state.status ?? "Iniciando";
            string detail = state.message ?? string.Empty;
            string toneName;
            switch (code)
            {
                case "connected":
                    toneName = "Green";
                    break;
                case "reconnecting":
                    toneName = "Yellow";
                    break;
                case "disconnected":
                case "invalid_pairing":
                    toneName = "Red";
                    break;
                default:
                    toneName = "Gray";
                    break;
            }

            return new EvaluatedUiState
            {
                ToneName = toneName,
                Code = code,
                Label = label,
                Detail = string.IsNullOrWhiteSpace(detail) ? "Última atualização: " + updated.ToLocalTime().ToString("HH:mm:ss") : detail
            };
        }
    }

    internal static class BrandIcons
    {
        internal static readonly Color BrandOrange = Color.FromArgb(249, 115, 22);
        internal static readonly Color BrandOrangeDark = Color.FromArgb(234, 88, 12);
        internal static readonly Color BrandInk = Color.FromArgb(24, 24, 27);

        internal static Bitmap RenderPrinterBitmap(int size, TrayBadgeTone? badgeTone)
        {
            var bmp = new Bitmap(size, size, System.Drawing.Imaging.PixelFormat.Format32bppArgb);
            using (var g = Graphics.FromImage(bmp))
            {
                g.SmoothingMode = SmoothingMode.AntiAlias;
                g.InterpolationMode = InterpolationMode.HighQualityBicubic;
                g.PixelOffsetMode = PixelOffsetMode.HighQuality;
                g.Clear(Color.Transparent);

                float s = size;
                float pad = s * 0.04f;
                float bgSize = s - (pad * 2f);
                float radius = bgSize * 0.22f;

                using (var path = CreateRoundedRect(pad, pad, bgSize, bgSize, radius))
                using (var grad = new LinearGradientBrush(
                    new RectangleF(pad, pad, bgSize, bgSize),
                    Color.FromArgb(255, 251, 146, 60),
                    BrandOrangeDark,
                    90f))
                {
                    g.FillPath(grad, path);
                }

                using (var white = new SolidBrush(Color.White))
                using (var dark = new SolidBrush(BrandInk))
                using (var accent = new SolidBrush(Color.FromArgb(255, 254, 215, 170)))
                {
                    g.FillRectangle(white, s * 0.30f, s * 0.17f, s * 0.40f, s * 0.16f);
                    using (var body = CreateRoundedRect(s * 0.17f, s * 0.32f, s * 0.66f, s * 0.34f, s * 0.08f))
                    {
                        g.FillPath(white, body);
                    }
                    if (size >= 24)
                    {
                        g.FillEllipse(accent, s * 0.70f, s * 0.39f, s * 0.07f, s * 0.07f);
                    }
                    g.FillRectangle(dark, s * 0.25f, s * 0.51f, s * 0.50f, s * 0.10f);
                    g.FillRectangle(white, s * 0.30f, s * 0.55f, s * 0.40f, s * 0.28f);
                    if (size >= 24)
                    {
                        using (var line = new SolidBrush(BrandOrangeDark))
                        {
                            g.FillRectangle(line, s * 0.36f, s * 0.63f, s * 0.28f, Math.Max(1f, s * 0.045f));
                            g.FillRectangle(line, s * 0.36f, s * 0.72f, s * 0.20f, Math.Max(1f, s * 0.045f));
                        }
                    }
                }

                if (badgeTone.HasValue)
                {
                    Color dotColor;
                    switch (badgeTone.Value)
                    {
                        case TrayBadgeTone.Green:
                            dotColor = Color.FromArgb(22, 163, 74);
                            break;
                        case TrayBadgeTone.Yellow:
                            dotColor = Color.FromArgb(234, 179, 8);
                            break;
                        case TrayBadgeTone.Red:
                            dotColor = Color.FromArgb(220, 38, 38);
                            break;
                        default:
                            dotColor = Color.FromArgb(107, 114, 128);
                            break;
                    }

                    float dotSize = Math.Max(7f, s * 0.36f);
                    float dotX = s - dotSize - (s * 0.02f);
                    float dotY = s - dotSize - (s * 0.02f);
                    float ring = Math.Max(1.5f, s * 0.07f);

                    using (var ringBrush = new SolidBrush(Color.White))
                    using (var dotBrush = new SolidBrush(dotColor))
                    {
                        g.FillEllipse(ringBrush, dotX - ring, dotY - ring, dotSize + ring * 2f, dotSize + ring * 2f);
                        g.FillEllipse(dotBrush, dotX, dotY, dotSize, dotSize);
                    }
                }
            }
            return bmp;
        }

        internal static Icon CreateTrayIcon(TrayBadgeTone tone)
        {
            using (var bmp = RenderPrinterBitmap(32, tone))
            {
                IntPtr hIcon = bmp.GetHicon();
                try
                {
                    return (Icon)Icon.FromHandle(hIcon).Clone();
                }
                finally
                {
                    NativeMethods.DestroyIcon(hIcon);
                }
            }
        }

        private static GraphicsPath CreateRoundedRect(float x, float y, float w, float h, float r)
        {
            var path = new GraphicsPath();
            float d = r * 2f;
            path.AddArc(x, y, d, d, 180, 90);
            path.AddArc(x + w - d, y, d, d, 270, 90);
            path.AddArc(x + w - d, y + h - d, d, d, 0, 90);
            path.AddArc(x, y + h - d, d, d, 90, 90);
            path.CloseFigure();
            return path;
        }
    }

    internal static class DpapiHelper
    {
        internal static string ProtectToken(string token)
        {
            byte[] plain = Encoding.Unicode.GetBytes(token);
            byte[] cipher = ProtectedData.Protect(plain, null, DataProtectionScope.CurrentUser);
            Array.Clear(plain, 0, plain.Length);
            var sb = new StringBuilder(cipher.Length * 2);
            foreach (byte b in cipher)
            {
                sb.Append(b.ToString("x2"));
            }
            return sb.ToString();
        }

        internal static string UnprotectToken(string hex)
        {
            if (string.IsNullOrWhiteSpace(hex) || (hex.Length % 2) != 0)
            {
                throw new InvalidOperationException("Token protegido inválido.");
            }
            byte[] cipher = new byte[hex.Length / 2];
            for (int i = 0; i < cipher.Length; i++)
            {
                cipher[i] = Convert.ToByte(hex.Substring(i * 2, 2), 16);
            }
            byte[] plain = ProtectedData.Unprotect(cipher, null, DataProtectionScope.CurrentUser);
            try
            {
                return Encoding.Unicode.GetString(plain);
            }
            finally
            {
                Array.Clear(plain, 0, plain.Length);
            }
        }
    }

    internal sealed class ConfigureTokenDialog : Form
    {
        private readonly TextBox _tokenBox;
        private readonly bool _hasExisting;

        internal string ProtectedTokenResult { get; private set; }
        internal string ExistingApiBaseUrl { get; private set; }

        internal ConfigureTokenDialog(AgentSettingsData existing)
        {
            _hasExisting = existing != null && !string.IsNullOrWhiteSpace(existing.protectedToken);
            ExistingApiBaseUrl = existing != null ? existing.apiBaseUrl : null;

            Text = "Configurar PedeHub Print Agent";
            Size = new Size(520, 265);
            StartPosition = FormStartPosition.CenterParent;
            FormBorderStyle = FormBorderStyle.FixedDialog;
            MaximizeBox = false;
            MinimizeBox = false;
            BackColor = Color.White;
            Font = new Font("Segoe UI", 9.5f);

            var intro = new Label
            {
                Location = new Point(22, 18),
                Size = new Size(460, 42),
                Text = "No painel PedeHub, acesse Configurações > Impressão > Agentes Locais e cole o token exibido uma única vez (phpa_...).",
                ForeColor = Color.FromArgb(63, 63, 70)
            };
            Controls.Add(intro);

            var lbl = new Label
            {
                Location = new Point(22, 74),
                Size = new Size(460, 20),
                Text = _hasExisting ? "Novo token (deixe vazio para manter o pareamento atual)" : "Token do agente",
                Font = new Font("Segoe UI", 9f, FontStyle.Bold),
                ForeColor = BrandIcons.BrandInk
            };
            Controls.Add(lbl);

            _tokenBox = new TextBox
            {
                Location = new Point(22, 98),
                Size = new Size(460, 26),
                UseSystemPasswordChar = true
            };
            Controls.Add(_tokenBox);

            var note = new Label
            {
                Location = new Point(22, 134),
                Size = new Size(460, 34),
                Text = "A URL da API é gerenciada centralmente. O token é protegido pelo Windows (DPAPI) para esta conta.",
                Font = new Font("Segoe UI", 8.5f),
                ForeColor = Color.FromArgb(113, 113, 122)
            };
            Controls.Add(note);

            var btnSave = new Button
            {
                Location = new Point(276, 180),
                Size = new Size(120, 32),
                Text = "Salvar",
                BackColor = BrandIcons.BrandOrange,
                ForeColor = Color.White,
                FlatStyle = FlatStyle.Flat
            };
            btnSave.FlatAppearance.BorderSize = 0;
            btnSave.Click += (s, e) => OnSave(existing);
            Controls.Add(btnSave);

            var btnCancel = new Button
            {
                Location = new Point(406, 180),
                Size = new Size(76, 32),
                Text = "Cancelar",
                DialogResult = DialogResult.Cancel
            };
            Controls.Add(btnCancel);

            AcceptButton = btnSave;
            CancelButton = btnCancel;
        }

        private void OnSave(AgentSettingsData existing)
        {
            string token = (_tokenBox.Text ?? string.Empty).Trim();
            if (!string.IsNullOrEmpty(token))
            {
                if (token.Length < 24 || token.Length > 200 || !token.StartsWith("phpa_", StringComparison.Ordinal))
                {
                    MessageBox.Show(this, "O token informado não possui o formato esperado (phpa_...).", "Configuração inválida", MessageBoxButtons.OK, MessageBoxIcon.Warning);
                    return;
                }
                ProtectedTokenResult = DpapiHelper.ProtectToken(token);
            }
            else if (_hasExisting)
            {
                ProtectedTokenResult = existing.protectedToken;
            }
            else
            {
                MessageBox.Show(this, "Cole o token gerado no painel PedeHub.", "Configuração inválida", MessageBoxButtons.OK, MessageBoxIcon.Warning);
                return;
            }

            DialogResult = DialogResult.OK;
            Close();
        }
    }

    internal sealed class MainForm : Form
    {
        private const string AgentVersion = "0.1.0";
        private const string BootstrapUrl = "https://api2.kigula.dpdns.org";
        private const string TrustedOrigins = "https://api2.kigula.dpdns.org";
        private const string MerchantPanelUrl = "https://pedehub.vercel.app/settings/printing";

        private readonly string _installDir;
        private readonly string _stateDir;
        private readonly string _logDir;
        private readonly string _settingsPath;
        private readonly string _statusFilePath;
        private readonly string _stopSignalPath;
        private readonly string _workerPidPath;
        private readonly string _trayPidPath;
        private readonly string _pipeName;
        private readonly JavaScriptSerializer _json = new JavaScriptSerializer();

        private readonly NotifyIcon _trayIcon;
        private readonly ContextMenuStrip _trayMenu;
        private readonly ToolStripMenuItem _trayStatusItem;
        private readonly ToolStripMenuItem _trayVersionItem;
        private readonly System.Windows.Forms.Timer _monitorTimer;

        private readonly Panel _statusDot;
        private readonly Label _connectionValue;
        private readonly Label _connectionDetail;
        private readonly Label _pairingValue;
        private readonly Label _storeValue;
        private readonly Label _startupValue;
        private readonly ListBox _printersList;

        private Process _workerProcess;
        private StreamWriter _stdoutWriter;
        private StreamWriter _stderrWriter;
        private Icon _currentTrayIcon;
        private TrayBadgeTone? _currentBadgeTone;
        private bool _explicitExit;
        private bool _stopping;
        private DateTime _nextStartAt = DateTime.UtcNow;
        private DateTimeOffset _workerStartedAtUtc = DateTimeOffset.MinValue;
        private string _startupErrorDetail;
        private string _lastAlertedState;
        private Thread _pipeThread;
        private volatile bool _pipeRunning = true;

        internal MainForm(string installDir, string stateDir, string pipeName, bool startMinimized, bool openConfigOnStart)
        {
            _installDir = installDir;
            _stateDir = stateDir;
            _logDir = Path.Combine(installDir, "logs");
            _settingsPath = Path.Combine(installDir, "settings.json");
            _statusFilePath = Path.Combine(_stateDir, "agent-status.json");
            _stopSignalPath = Path.Combine(_stateDir, "stop.signal");
            _workerPidPath = Path.Combine(_stateDir, "worker.pid");
            _trayPidPath = Path.Combine(_stateDir, "tray.pid");
            _pipeName = pipeName;

            Directory.CreateDirectory(_stateDir);
            Directory.CreateDirectory(_logDir);

            // Window setup
            Text = "PedeHub Print Agent";
            Size = new Size(540, 620);
            MinimumSize = new Size(540, 620);
            MaximumSize = new Size(540, 620);
            StartPosition = FormStartPosition.CenterScreen;
            FormBorderStyle = FormBorderStyle.FixedSingle;
            MaximizeBox = false;
            BackColor = Color.FromArgb(249, 250, 251);
            Font = new Font("Segoe UI", 9.5f);

            string icoPath = Path.Combine(_installDir, "pedehub-printer.ico");
            if (File.Exists(icoPath))
            {
                Icon = new Icon(icoPath);
            }
            else
            {
                Icon = BrandIcons.CreateTrayIcon(TrayBadgeTone.Gray);
            }

            // Brand header
            var header = new Panel
            {
                Dock = DockStyle.Top,
                Height = 72,
                BackColor = BrandIcons.BrandInk
            };
            var logoBox = new PictureBox
            {
                Location = new Point(20, 14),
                Size = new Size(44, 44),
                Image = BrandIcons.RenderPrinterBitmap(44, null)
            };
            var titleLbl = new Label
            {
                Location = new Point(76, 14),
                Size = new Size(320, 26),
                Text = "PedeHub Print Agent",
                Font = new Font("Segoe UI", 13f, FontStyle.Bold),
                ForeColor = Color.White
            };
            var subtitleLbl = new Label
            {
                Location = new Point(76, 40),
                Size = new Size(330, 18),
                Text = "Impressão térmica local segura",
                Font = new Font("Segoe UI", 8.5f),
                ForeColor = Color.FromArgb(212, 212, 216)
            };
            var versionBadge = new Label
            {
                Location = new Point(436, 23),
                Size = new Size(72, 24),
                Text = "v" + AgentVersion,
                TextAlign = ContentAlignment.MiddleCenter,
                BackColor = BrandIcons.BrandOrange,
                ForeColor = Color.White,
                Font = new Font("Segoe UI", 8.5f, FontStyle.Bold)
            };
            header.Controls.AddRange(new Control[] { logoBox, titleLbl, subtitleLbl, versionBadge });
            Controls.Add(header);

            // Connection card
            var connCard = CreateCard(20, 88, 484, 82);
            var connTitle = CreateCardLabel("Conexão com o PedeHub", 14, 10);
            _statusDot = new Panel
            {
                Location = new Point(14, 36),
                Size = new Size(12, 12),
                BackColor = Color.FromArgb(107, 114, 128)
            };
            var gp = new GraphicsPath();
            gp.AddEllipse(0, 0, 12, 12);
            _statusDot.Region = new Region(gp);

            _connectionValue = new Label
            {
                Location = new Point(32, 32),
                Size = new Size(430, 22),
                Text = "Iniciando...",
                Font = new Font("Segoe UI", 10.5f, FontStyle.Bold),
                ForeColor = BrandIcons.BrandInk
            };
            _connectionDetail = new Label
            {
                Location = new Point(14, 56),
                Size = new Size(456, 18),
                Text = "Aguardando comunicação autenticada com a API.",
                Font = new Font("Segoe UI", 8.2f),
                ForeColor = Color.FromArgb(113, 113, 122)
            };
            connCard.Controls.AddRange(new Control[] { connTitle, _statusDot, _connectionValue, _connectionDetail });
            Controls.Add(connCard);

            // Pairing & Store card
            var infoCard = CreateCard(20, 180, 484, 118);
            var pairTitle = CreateCardLabel("Pareamento", 14, 10);
            _pairingValue = CreateValueLabel("Verificando...", 14, 28, 456);
            var storeTitle = CreateCardLabel("Estabelecimento / Unidade", 14, 52);
            _storeValue = CreateValueLabel("Aguardando identificação da API", 14, 70, 456);
            var startupTitle = CreateCardLabel("Inicialização automática com Windows", 14, 92);
            _startupValue = new Label
            {
                Location = new Point(250, 92),
                Size = new Size(220, 18),
                TextAlign = ContentAlignment.MiddleRight,
                Text = IsAutoStartEnabled() ? "Ativada" : "Desativada",
                Font = new Font("Segoe UI", 8.5f, FontStyle.Bold),
                ForeColor = Color.FromArgb(63, 63, 70)
            };
            infoCard.Controls.AddRange(new Control[] { pairTitle, _pairingValue, storeTitle, _storeValue, startupTitle, _startupValue });
            Controls.Add(infoCard);

            // Printers card
            var printersCard = CreateCard(20, 308, 484, 146);
            var printersTitle = CreateCardLabel("Impressoras detectadas no Windows (Spooler)", 14, 10);
            _printersList = new ListBox
            {
                Location = new Point(14, 30),
                Size = new Size(456, 86),
                BorderStyle = BorderStyle.FixedSingle,
                Font = new Font("Segoe UI", 8.8f)
            };
            var printersNote = new Label
            {
                Location = new Point(14, 120),
                Size = new Size(456, 18),
                Text = "Listagem do spooler Windows; não comprova disponibilidade física nem papel.",
                Font = new Font("Segoe UI", 7.8f),
                ForeColor = Color.FromArgb(113, 113, 122)
            };
            printersCard.Controls.AddRange(new Control[] { printersTitle, _printersList, printersNote });
            Controls.Add(printersCard);

            // Action buttons
            var btnConfigure = CreateActionButton("Configurar agente", 20, 470, 154, true);
            btnConfigure.Click += (s, e) => OpenConfigureDialog();
            var btnRestart = CreateActionButton("Reiniciar agente", 185, 470, 154, false);
            btnRestart.Click += (s, e) => RestartWorker();
            var btnLogs = CreateActionButton("Abrir logs", 350, 470, 154, false);
            btnLogs.Click += (s, e) => OpenLogsFolder();

            var btnPanel = CreateActionButton("Abrir painel PedeHub", 20, 514, 154, false);
            btnPanel.Click += (s, e) => OpenMerchantPanel();
            var btnMinimize = CreateActionButton("Minimizar para bandeja", 185, 514, 154, false);
            btnMinimize.Click += (s, e) => Hide();
            var btnExit = CreateActionButton("Sair do agente", 350, 514, 154, false);
            btnExit.ForeColor = Color.FromArgb(185, 28, 28);
            btnExit.Click += (s, e) => ExitApplication();

            Controls.AddRange(new Control[] { btnConfigure, btnRestart, btnLogs, btnPanel, btnMinimize, btnExit });

            // Tray setup
            _trayMenu = new ContextMenuStrip();
            _trayStatusItem = new ToolStripMenuItem("Status: Iniciando") { Enabled = false };
            _trayVersionItem = new ToolStripMenuItem("Versão: " + AgentVersion) { Enabled = false };
            var mOpen = new ToolStripMenuItem("Abrir PedeHub Print Agent");
            mOpen.Font = new Font(mOpen.Font, FontStyle.Bold);
            mOpen.Click += (s, e) => RestoreFromTray();
            var mConfigure = new ToolStripMenuItem("Configurar agente");
            mConfigure.Click += (s, e) => { RestoreFromTray(); OpenConfigureDialog(); };
            var mLogs = new ToolStripMenuItem("Abrir logs");
            mLogs.Click += (s, e) => OpenLogsFolder();
            var mPanel = new ToolStripMenuItem("Abrir painel PedeHub");
            mPanel.Click += (s, e) => OpenMerchantPanel();
            var mRestart = new ToolStripMenuItem("Reiniciar agente");
            mRestart.Click += (s, e) => RestartWorker();
            var mExit = new ToolStripMenuItem("Sair do agente");
            mExit.Click += (s, e) => ExitApplication();

            _trayMenu.Items.AddRange(new ToolStripItem[]
            {
                _trayStatusItem,
                _trayVersionItem,
                new ToolStripSeparator(),
                mOpen,
                mConfigure,
                mLogs,
                mPanel,
                mRestart,
                new ToolStripSeparator(),
                mExit
            });

            _trayIcon = new NotifyIcon
            {
                ContextMenuStrip = _trayMenu,
                Visible = true
            };
            _trayIcon.DoubleClick += (s, e) => RestoreFromTray();
            UpdateTrayBadge(TrayBadgeTone.Gray, "Iniciando");

            // Write tray.pid
            WriteJsonFile(_trayPidPath, new Dictionary<string, object>
            {
                { "pid", Process.GetCurrentProcess().Id },
                { "startedAt", DateTime.UtcNow.ToString("o") }
            });

            StartPipeServer();

            _monitorTimer = new System.Windows.Forms.Timer { Interval = 2000 };
            _monitorTimer.Tick += (s, e) => OnMonitorTick();

            FormClosing += OnFormClosing;
            Shown += (s, e) =>
            {
                if (startMinimized)
                {
                    Hide();
                }
                if (openConfigOnStart)
                {
                    BeginInvoke((Action)OpenConfigureDialog);
                }
            };

            if (startMinimized)
            {
                WindowState = FormWindowState.Minimized;
                ShowInTaskbar = false;
            }

            StartWorker();
            _monitorTimer.Start();
            RefreshUiFromState();
        }

        private static Panel CreateCard(int x, int y, int w, int h)
        {
            var panel = new Panel
            {
                Location = new Point(x, y),
                Size = new Size(w, h),
                BackColor = Color.White,
                BorderStyle = BorderStyle.FixedSingle
            };
            return panel;
        }

        private static Label CreateCardLabel(string text, int x, int y)
        {
            return new Label
            {
                Location = new Point(x, y),
                Size = new Size(230, 16),
                Text = text,
                Font = new Font("Segoe UI", 8f, FontStyle.Bold),
                ForeColor = Color.FromArgb(113, 113, 122)
            };
        }

        private static Label CreateValueLabel(string text, int x, int y, int w)
        {
            return new Label
            {
                Location = new Point(x, y),
                Size = new Size(w, 20),
                Text = text,
                Font = new Font("Segoe UI", 9.5f),
                ForeColor = BrandIcons.BrandInk
            };
        }

        private static Button CreateActionButton(string text, int x, int y, int w, bool primary)
        {
            var btn = new Button
            {
                Location = new Point(x, y),
                Size = new Size(w, 34),
                Text = text,
                Font = new Font("Segoe UI", 9f, primary ? FontStyle.Bold : FontStyle.Regular),
                BackColor = primary ? BrandIcons.BrandOrange : Color.White,
                ForeColor = primary ? Color.White : BrandIcons.BrandInk,
                FlatStyle = FlatStyle.Flat,
                Cursor = Cursors.Hand
            };
            if (primary)
            {
                btn.FlatAppearance.BorderSize = 0;
            }
            else
            {
                btn.FlatAppearance.BorderColor = Color.FromArgb(212, 212, 216);
            }
            return btn;
        }

        private void StartPipeServer()
        {
            _pipeThread = new Thread(() =>
            {
                while (_pipeRunning)
                {
                    try
                    {
                        using (var server = new NamedPipeServerStream(_pipeName, PipeDirection.In, 1, PipeTransmissionMode.Message, PipeOptions.Asynchronous))
                        {
                            var asyncResult = server.BeginWaitForConnection(null, null);
                            while (_pipeRunning && !asyncResult.AsyncWaitHandle.WaitOne(300)) { }
                            if (!_pipeRunning) break;
                            server.EndWaitForConnection(asyncResult);

                            using (var reader = new StreamReader(server, Encoding.UTF8))
                            {
                                string cmd = (reader.ReadLine() ?? string.Empty).Trim();
                                if (!_pipeRunning) break;
                                BeginInvoke((Action)(() =>
                                {
                                    RestoreFromTray();
                                    if (cmd == "CONFIGURE")
                                    {
                                        OpenConfigureDialog();
                                    }
                                }));
                            }
                        }
                    }
                    catch
                    {
                        Thread.Sleep(250);
                    }
                }
            })
            {
                IsBackground = true
            };
            _pipeThread.Start();
        }

        internal void RestoreFromTray()
        {
            ShowInTaskbar = true;
            Show();
            if (WindowState == FormWindowState.Minimized)
            {
                WindowState = FormWindowState.Normal;
            }
            Activate();
            BringToFront();
        }

        private void OnFormClosing(object sender, FormClosingEventArgs e)
        {
            if (!_explicitExit && e.CloseReason == CloseReason.UserClosing)
            {
                e.Cancel = true;
                ShowInTaskbar = false;
                Hide();
            }
        }

        private void WriteHostLog(string message)
        {
            try
            {
                string logPath = Path.Combine(_logDir, "tray-host.log");
                if (File.Exists(logPath) && new FileInfo(logPath).Length >= 1048576)
                {
                    string prev = Path.Combine(_logDir, "tray-host.prev.log");
                    if (File.Exists(prev)) File.Delete(prev);
                    File.Move(logPath, prev);
                }
                File.AppendAllText(logPath, string.Format("[{0:yyyy-MM-dd HH:mm:ss}] {1}{2}", DateTime.Now, message, Environment.NewLine), Encoding.UTF8);
            }
            catch { }
        }

        private void WriteJsonFile(string path, object data)
        {
            string tmp = path + ".tmp";
            File.WriteAllText(tmp, _json.Serialize(data), new UTF8Encoding(false));
            if (File.Exists(path)) File.Delete(path);
            File.Move(tmp, path);
        }

        private AgentSettingsData ReadSettings()
        {
            if (!File.Exists(_settingsPath)) return null;
            try
            {
                return _json.Deserialize<AgentSettingsData>(File.ReadAllText(_settingsPath, Encoding.UTF8));
            }
            catch
            {
                return null;
            }
        }

        private List<Process> FindOrphanWorkers()
        {
            var result = new List<Process>();
            string expectedNode = Path.GetFullPath(Path.Combine(_installDir, "node.exe"));
            int currentWorkerId = _workerProcess != null ? _workerProcess.Id : -1;

            foreach (var proc in Process.GetProcessesByName("node"))
            {
                if (proc.Id == currentWorkerId)
                {
                    proc.Dispose();
                    continue;
                }
                try
                {
                    string exe = Path.GetFullPath(proc.MainModule.FileName);
                    if (string.Equals(exe, expectedNode, StringComparison.OrdinalIgnoreCase))
                    {
                        result.Add(proc);
                        continue;
                    }
                }
                catch { }
                proc.Dispose();
            }
            return result;
        }

        private bool StopWorkerAndConfirm(int gracefulSeconds)
        {
            UpdateTrayBadge(TrayBadgeTone.Gray, "Encerrando");
            File.WriteAllText(_stopSignalPath, DateTime.UtcNow.ToString("o"), new UTF8Encoding(false));

            if (_workerProcess != null)
            {
                try
                {
                    if (!_workerProcess.HasExited)
                    {
                        if (!_workerProcess.WaitForExit(gracefulSeconds * 1000))
                        {
                            WriteHostLog("Encerramento gracioso excedeu prazo; aplicando encerramento forçado.");
                            _workerProcess.Kill();
                            _workerProcess.WaitForExit(5000);
                        }
                    }
                }
                catch { }
                finally
                {
                    CloseLogWriters();
                    _workerProcess.Dispose();
                    _workerProcess = null;
                }
            }

            // Encerrar eventuais workers órfãos deste diretório
            DateTime deadline = DateTime.UtcNow.AddSeconds(gracefulSeconds);
            while (DateTime.UtcNow < deadline)
            {
                var orphans = FindOrphanWorkers();
                bool any = orphans.Count > 0;
                foreach (var p in orphans) p.Dispose();
                if (!any) break;
                Thread.Sleep(250);
            }

            var remaining = FindOrphanWorkers();
            foreach (var p in remaining)
            {
                try
                {
                    if (!p.HasExited)
                    {
                        p.Kill();
                        p.WaitForExit(3000);
                    }
                }
                catch { }
                p.Dispose();
            }

            var finalCheck = FindOrphanWorkers();
            int remainingCount = finalCheck.Count;
            foreach (var p in finalCheck) p.Dispose();

            if (remainingCount > 0)
            {
                WriteHostLog(string.Format("Falha ao encerrar {0} worker(s) anterior(es).", remainingCount));
                return false;
            }

            try { if (File.Exists(_stopSignalPath)) File.Delete(_stopSignalPath); } catch { }
            try { if (File.Exists(_workerPidPath)) File.Delete(_workerPidPath); } catch { }
            return true;
        }

        private void CloseLogWriters()
        {
            try { if (_stdoutWriter != null) { _stdoutWriter.Dispose(); _stdoutWriter = null; } } catch { }
            try { if (_stderrWriter != null) { _stderrWriter.Dispose(); _stderrWriter = null; } } catch { }
        }

        private bool IsWorkerAlive()
        {
            if (_workerProcess == null) return false;
            try
            {
                return !_workerProcess.HasExited;
            }
            catch
            {
                return false;
            }
        }

        private void StartWorker()
        {
            if (IsWorkerAlive())
            {
                return;
            }
            if (_workerProcess != null)
            {
                CloseLogWriters();
                _workerProcess.Dispose();
                _workerProcess = null;
            }

            _nextStartAt = DateTime.UtcNow.AddSeconds(30);
            try
            {
                if (!StopWorkerAndConfirm(10))
                {
                    _startupErrorDetail = "Feche processos remanescentes e clique em Reiniciar agente.";
                    UpdateTrayBadge(TrayBadgeTone.Red, "Erro ao encerrar processo anterior");
                    _connectionValue.Text = "Processo anterior ainda ativo";
                    _connectionDetail.Text = _startupErrorDetail;
                    return;
                }

                var settings = ReadSettings();
                if (settings == null || string.IsNullOrWhiteSpace(settings.protectedToken))
                {
                    _startupErrorDetail = null;
                    UpdateTrayBadge(TrayBadgeTone.Gray, "Aguardando configuração");
                    _connectionValue.Text = "Pareamento pendente";
                    _connectionDetail.Text = "Clique em Configurar agente e cole o token do painel PedeHub.";
                    _pairingValue.Text = "Não configurado";
                    return;
                }

                string token = DpapiHelper.UnprotectToken(settings.protectedToken);
                string apiUrl = !string.IsNullOrWhiteSpace(settings.apiBaseUrl) ? settings.apiBaseUrl : BootstrapUrl;

                PruneOldLogs();
                string stamp = DateTime.Now.ToString("yyyyMMdd-HHmmss");
                _stdoutWriter = new StreamWriter(Path.Combine(_logDir, "agent-" + stamp + ".log"), false, Encoding.UTF8) { AutoFlush = true };
                _stderrWriter = new StreamWriter(Path.Combine(_logDir, "agent-errors-" + stamp + ".log"), false, Encoding.UTF8) { AutoFlush = true };

                var psi = new ProcessStartInfo
                {
                    FileName = Path.Combine(_installDir, "node.exe"),
                    Arguments = "cli.js",
                    WorkingDirectory = _installDir,
                    UseShellExecute = false,
                    CreateNoWindow = true,
                    RedirectStandardOutput = true,
                    RedirectStandardError = true
                };
                psi.EnvironmentVariables["PRINT_AGENT_TOKEN"] = token;
                psi.EnvironmentVariables["PRINT_AGENT_API_URL"] = apiUrl;
                psi.EnvironmentVariables["PRINT_AGENT_BOOTSTRAP_URL"] = BootstrapUrl;
                psi.EnvironmentVariables["PRINT_AGENT_TRUSTED_ORIGINS"] = TrustedOrigins;
                psi.EnvironmentVariables["PRINT_AGENT_ALLOW_LOOPBACK_HTTP"] = "false";
                psi.EnvironmentVariables["PRINT_AGENT_REQUEST_TIMEOUT_MS"] = "15000";
                psi.EnvironmentVariables["PRINT_AGENT_STATE_DIR"] = _stateDir;
                psi.EnvironmentVariables["PRINT_AGENT_STOP_FILE"] = _stopSignalPath;

                _workerProcess = new Process { StartInfo = psi, EnableRaisingEvents = true };
                _workerProcess.OutputDataReceived += (s, e) =>
                {
                    if (e.Data != null && _stdoutWriter != null)
                    {
                        try { _stdoutWriter.WriteLine(e.Data); } catch { }
                    }
                };
                _workerProcess.ErrorDataReceived += (s, e) =>
                {
                    if (e.Data != null && _stderrWriter != null)
                    {
                        try { _stderrWriter.WriteLine(e.Data); } catch { }
                    }
                };

                _workerStartedAtUtc = DateTimeOffset.UtcNow;
                _startupErrorDetail = null;
                _workerProcess.Start();
                _workerProcess.BeginOutputReadLine();
                _workerProcess.BeginErrorReadLine();

                _nextStartAt = DateTime.MaxValue;
                UpdateTrayBadge(TrayBadgeTone.Gray, "Iniciando");
                WriteHostLog("Worker Node.js iniciado com sucesso.");
            }
            catch (Exception ex)
            {
                _startupErrorDetail = ex.Message;
                UpdateTrayBadge(TrayBadgeTone.Red, "Erro ao iniciar");
                WriteHostLog("Falha ao iniciar worker: " + ex.Message);
            }
        }

        private void PruneOldLogs()
        {
            foreach (string pattern in new[] { "agent-[0-9]*.log", "agent-errors-[0-9]*.log" })
            {
                try
                {
                    var old = new DirectoryInfo(_logDir).GetFiles(pattern).OrderByDescending(f => f.LastWriteTimeUtc).Skip(20);
                    foreach (var f in old) f.Delete();
                }
                catch { }
            }
        }

        private void RestartWorker()
        {
            StopWorkerAndConfirm(10);
            _lastAlertedState = null;
            StartWorker();
            RefreshUiFromState();
        }

        private void OpenConfigureDialog()
        {
            var existing = ReadSettings();
            using (var dlg = new ConfigureTokenDialog(existing))
            {
                if (dlg.ShowDialog(this) == DialogResult.OK)
                {
                    WriteJsonFile(_settingsPath, new AgentSettingsData
                    {
                        apiBaseUrl = dlg.ExistingApiBaseUrl,
                        protectedToken = dlg.ProtectedTokenResult
                    });
                    RestartWorker();
                }
            }
        }

        private void OpenLogsFolder()
        {
            Process.Start("explorer.exe", "\"" + _logDir + "\"");
        }

        private void OpenMerchantPanel()
        {
            Process.Start(new ProcessStartInfo(MerchantPanelUrl) { UseShellExecute = true });
        }

        private static bool IsAutoStartEnabled()
        {
            try
            {
                var psi = new ProcessStartInfo
                {
                    FileName = "schtasks.exe",
                    Arguments = "/query /tn PedeHubPrintAgent",
                    UseShellExecute = false,
                    CreateNoWindow = true,
                    RedirectStandardOutput = true,
                    RedirectStandardError = true
                };
                using (var p = Process.Start(psi))
                {
                    p.WaitForExit(2000);
                    return p.ExitCode == 0;
                }
            }
            catch
            {
                return false;
            }
        }

        private void OnMonitorTick()
        {
            if (_workerProcess != null)
            {
                bool exited = false;
                int exitCode = 0;
                try
                {
                    exited = _workerProcess.HasExited;
                    if (exited) exitCode = _workerProcess.ExitCode;
                }
                catch { exited = true; }

                if (exited)
                {
                    CloseLogWriters();
                    _workerProcess.Dispose();
                    _workerProcess = null;
                    WriteHostLog("Worker encerrou com código " + exitCode + ".");
                    UpdateTrayBadge(TrayBadgeTone.Yellow, "Reconectando");
                    _nextStartAt = DateTime.UtcNow.AddSeconds(10);
                }
            }

            if (!_stopping && _workerProcess == null && DateTime.UtcNow >= _nextStartAt)
            {
                StartWorker();
            }

            RefreshUiFromState();
        }

        private void RefreshUiFromState()
        {
            var settings = ReadSettings();
            bool hasPairing = settings != null && !string.IsNullOrWhiteSpace(settings.protectedToken);
            bool workerAlive = IsWorkerAlive();

            AgentStatusData state = null;
            if (hasPairing && workerAlive && File.Exists(_statusFilePath))
            {
                try
                {
                    state = _json.Deserialize<AgentStatusData>(File.ReadAllText(_statusFilePath, Encoding.UTF8));
                }
                catch
                {
                    // Leitura concorrente transitória ignorada
                }
            }

            var evaluated = AgentUiStateEvaluator.Evaluate(
                hasPairing,
                workerAlive,
                _workerStartedAtUtc,
                _startupErrorDetail,
                _stopping,
                state,
                DateTimeOffset.UtcNow
            );

            if (!hasPairing)
            {
                _pairingValue.Text = "Não configurado";
                _storeValue.Text = "Configure o token para parear esta unidade";
            }
            else if (evaluated.Code == "invalid_pairing")
            {
                _pairingValue.Text = "Pareamento inválido ou revogado";
                if (_lastAlertedState != "invalid_pairing")
                {
                    _lastAlertedState = "invalid_pairing";
                    _trayIcon.ShowBalloonTip(6000, "PedeHub Print Agent", "Pareamento inválido ou revogado. Use Configurar agente para colar um novo token.", ToolTipIcon.Warning);
                }
            }
            else
            {
                _pairingValue.Text = "Pareado (token protegido por DPAPI)";
            }

            if (evaluated.Code == "connected")
            {
                _lastAlertedState = "connected";
            }

            TrayBadgeTone tone;
            Color dotColor;
            switch (evaluated.ToneName)
            {
                case "Green":
                    tone = TrayBadgeTone.Green;
                    dotColor = Color.FromArgb(22, 163, 74);
                    break;
                case "Yellow":
                    tone = TrayBadgeTone.Yellow;
                    dotColor = Color.FromArgb(234, 179, 8);
                    break;
                case "Red":
                    tone = TrayBadgeTone.Red;
                    dotColor = Color.FromArgb(220, 38, 38);
                    break;
                default:
                    tone = TrayBadgeTone.Gray;
                    dotColor = Color.FromArgb(107, 114, 128);
                    break;
            }

            UpdateTrayBadge(tone, evaluated.Label);
            _statusDot.BackColor = dotColor;
            _connectionValue.Text = evaluated.Label;
            _connectionDetail.Text = evaluated.Detail;

            if (hasPairing && workerAlive && state != null && evaluated.Code != "starting")
            {
                if (!string.IsNullOrWhiteSpace(state.tenantName) || !string.IsNullOrWhiteSpace(state.storeName))
                {
                    string tenant = string.IsNullOrWhiteSpace(state.tenantName) ? "Estabelecimento" : state.tenantName;
                    string store = string.IsNullOrWhiteSpace(state.storeName) ? "Unidade" : state.storeName;
                    _storeValue.Text = tenant + " — " + store;
                }
                else
                {
                    _storeValue.Text = "Aguardando identificação da API";
                }
                UpdatePrintersList(state.printersDetected);
            }
            else if (hasPairing && !workerAlive)
            {
                _storeValue.Text = "Aguardando reinicialização do worker";
            }
        }

        private void UpdatePrintersList(string[] printers)
        {
            string[] items = (printers != null && printers.Length > 0) ? printers : new[] { "Nenhuma impressora detectada no spooler Windows" };
            if (_printersList.Items.Count == items.Length)
            {
                bool same = true;
                for (int i = 0; i < items.Length; i++)
                {
                    if (!string.Equals(_printersList.Items[i].ToString(), items[i], StringComparison.Ordinal))
                    {
                        same = false;
                        break;
                    }
                }
                if (same) return;
            }
            _printersList.BeginUpdate();
            _printersList.Items.Clear();
            foreach (string p in items) _printersList.Items.Add(p);
            _printersList.EndUpdate();
        }

        private void UpdateTrayBadge(TrayBadgeTone tone, string statusLabel)
        {
            if (_trayStatusItem != null)
            {
                _trayStatusItem.Text = "Status: " + statusLabel;
            }

            string trayText = "PedeHub Print Agent - " + statusLabel;
            if (trayText.Length > 63) trayText = trayText.Substring(0, 63);
            if (_trayIcon != null && _trayIcon.Text != trayText)
            {
                _trayIcon.Text = trayText;
            }

            if (_currentBadgeTone != tone)
            {
                Icon nextIcon = BrandIcons.CreateTrayIcon(tone);
                Icon prev = _currentTrayIcon;
                _currentTrayIcon = nextIcon;
                _currentBadgeTone = tone;
                _trayIcon.Icon = nextIcon;
                if (prev != null) prev.Dispose();
            }
        }

        private void ExitApplication()
        {
            _stopping = true;
            if (!StopWorkerAndConfirm(10))
            {
                _stopping = false;
                _explicitExit = false;
                _startupErrorDetail = "Não foi possível encerrar o processo do worker. Tente novamente ou finalize o processo manualmente.";
                RefreshUiFromState();
                RestoreFromTray();
                MessageBox.Show(
                    this,
                    "Não foi possível confirmar o encerramento do processo de impressão. O aplicativo permanecerá aberto para nova tentativa.",
                    "PedeHub Print Agent",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Warning
                );
                return;
            }

            _explicitExit = true;
            _pipeRunning = false;
            _monitorTimer.Stop();
            _trayIcon.Visible = false;
            _trayIcon.Dispose();
            if (_currentTrayIcon != null) _currentTrayIcon.Dispose();
            try { if (File.Exists(_trayPidPath)) File.Delete(_trayPidPath); } catch { }
            WriteHostLog("Aplicativo encerrado pelo usuário após confirmação do worker.");
            Application.ExitThread();
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing)
            {
                _pipeRunning = false;
                if (_monitorTimer != null) _monitorTimer.Dispose();
                if (_trayIcon != null) _trayIcon.Dispose();
                if (_trayMenu != null) _trayMenu.Dispose();
                if (_currentTrayIcon != null) _currentTrayIcon.Dispose();
                CloseLogWriters();
            }
            base.Dispose(disposing);
        }
    }

    internal static class Program
    {
        [STAThread]
        private static void Main(string[] args)
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);

            bool startMinimized = args.Any(a => string.Equals(a, "--minimized", StringComparison.OrdinalIgnoreCase));
            bool openConfig = args.Any(a => string.Equals(a, "--configure", StringComparison.OrdinalIgnoreCase));

            string installDir = AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\');
            string stateDir = Path.Combine(installDir, "state");
            for (int i = 0; i < args.Length - 1; i++)
            {
                if (string.Equals(args[i], "--state-dir", StringComparison.OrdinalIgnoreCase))
                {
                    stateDir = args[i + 1];
                }
            }

            string hash;
            using (var sha = SHA256.Create())
            {
                byte[] bytes = sha.ComputeHash(Encoding.UTF8.GetBytes(Path.GetFullPath(installDir).ToLowerInvariant()));
                hash = BitConverter.ToString(bytes).Replace("-", "").Substring(0, 12).ToLowerInvariant();
            }

            string mutexName = "Local\\PedeHubPrintAgentApp_" + hash;
            string pipeName = "PedeHubPrintAgentPipe_" + hash;

            bool createdNew;
            using (var mutex = new Mutex(true, mutexName, out createdNew))
            {
                if (!createdNew)
                {
                    try
                    {
                        using (var client = new NamedPipeClientStream(".", pipeName, PipeDirection.Out))
                        {
                            client.Connect(1500);
                            using (var writer = new StreamWriter(client, Encoding.UTF8))
                            {
                                writer.WriteLine(openConfig ? "CONFIGURE" : "SHOW");
                                writer.Flush();
                            }
                        }
                    }
                    catch { }
                    return;
                }

                using (var form = new MainForm(installDir, stateDir, pipeName, startMinimized, openConfig))
                {
                    Application.Run(form);
                }
            }
        }
    }
}
