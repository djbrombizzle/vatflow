using System;
using System.Net;
using System.Threading;
using System.Windows.Forms;

namespace TropoCars
{
    static class Program
    {
        [STAThread]
        static void Main(string[] args)
        {
            bool first;
            using (Mutex one = new Mutex(true, "TropoCARS-single-instance", out first))
            {
                bool updated = Array.IndexOf(args, Updater.RestartArg) >= 0;
                // Restarted by an update: the copy that started us is still closing, so wait for it.
                if (!first && updated)
                {
                    try { first = one.WaitOne(15000); } catch (AbandonedMutexException) { first = true; }
                }
                if (!first) { MessageBox.Show("TropoCARS is already running.", "TropoCARS"); return; }
                Updater.CleanUp(Application.ExecutablePath);
                ServicePointManager.SecurityProtocol |= SecurityProtocolType.Tls12;
                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);
                Application.Run(new MainForm(!updated));
            }
        }
    }
}
