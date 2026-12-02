'use client';

import React, { Suspense } from 'react';
import { useSearchParams } from 'next/navigation';
// ✅ [id] ෆෝල්ඩරය තුළ ඇති CustomerDetailClient එකට නිවැරදි Import Path එක
import CustomerDetailClient from '../[id]/CustomerDetailClient';
import { Loader2 } from 'lucide-react';

function CustomerViewContent() {
  const searchParams = useSearchParams();
  const customerId = searchParams.get('id') || searchParams.get('customerId') || searchParams.get('cid') || '';

  return (
    <div className="w-full min-h-screen bg-slate-50">
      <CustomerDetailClient id={customerId} customerId={customerId} />
    </div>
  );
}

export default function CustomerViewPage() {
  return (
    <Suspense
      fallback={
        <div className="flex flex-col items-center justify-center min-h-[60vh] p-8 gap-3">
          <Loader2 className="w-9 h-9 animate-spin text-emerald-600" />
          <p className="text-sm font-semibold text-slate-600">පාරිභෝගික ගිණුම් විස්තර පූරණය වෙමින් පවතී...</p>
        </div>
      }
    >
      <CustomerViewContent />
    </Suspense>
  );
}