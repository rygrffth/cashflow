import { NextResponse } from 'next/server';
import { fetchBankEmailsFromGmail } from '@/lib/gmailBankParser';

export async function POST(req: Request) {
  try {
    const { email, pass, limit } = await req.json();
    if (!email || !pass) {
      return NextResponse.json({ success: false, error: 'Email dan password dibutuhkan' }, { status: 400 });
    }

    const results = await fetchBankEmailsFromGmail(email, pass, Number(limit) || 10);
    return NextResponse.json({ success: true, data: results });
  } catch (error: any) {
    console.error('IMAP API Error:', error);
    return NextResponse.json({ success: false, error: error.message || String(error) }, { status: 500 });
  }
}
