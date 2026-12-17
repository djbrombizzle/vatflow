using System;
using System.Net;
using System.Threading;
using System.Windows.Forms;

namespace TropoCars
{
    static class Program
    {
        [STAThread]
        static void Main()
        {
            bool first;
            using (Mutex one = new Mutex(true, "TropoCARS-single-instance", out first))
            {
                if (!first) { MessageBox.Show("TropoCARS is already running.", "TropoCARS"); return; }
                ServicePointManager.SecurityProtocol |= SecurityProtocolType.Tls12;
                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);
                Application.Run(new MainForm());
            }
        }
    }
}
