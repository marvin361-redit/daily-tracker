// Claves públicas de tu proyecto Supabase.
// La "anon key" NO es secreta: está diseñada para vivir en el frontend.
// La seguridad real la da Row Level Security (ver supabase-setup.sql).
const SUPABASE_URL = 'https://skcfxkloayjxxpqxqmlq.supabase.co';
const SUPABASE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InNrY2Z4a2xvYXlqeHhwcXhxbWxxIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODQ3NTY4ODIsImV4cCI6MjEwMDMzMjg4Mn0.sHWemRrqi8Nfn9EymXAiLSchGMJuodM_E2EXiviNM8g';
// Clave pública VAPID para Web Push (pública por diseño). La privada vive
// solo como secreto de la Edge Function "send-reminders".
const VAPID_PUBLIC_KEY = 'BEQhbklPgtmAi6g90wUAK1fNHDBSVZyWaZpanx71yTMSl_FPCCEpShfPfPPMIJfIpMkfqA47Rqqb_4SRcJna8zM';
