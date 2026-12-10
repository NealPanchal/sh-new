'use client';

import React from 'react';
import { useRouter } from 'next/navigation';
import { Challan } from '@/types';
import { formatDateIndian, cn } from '@/lib/utils';
import {
  Trash2,
  Printer,
  Send,
  Edit,
} from 'lucide-react';

interface SwipeableChallanCardProps {
  challan: Challan;
  resolvedPhone?: string;
  canDelete?: boolean;
  onDelete: (challan: Challan) => void;
  onPrint: (challan: Challan, e: React.MouseEvent) => void;
  onWhatsApp: (challan: Challan, e: React.MouseEvent) => void;
}

export function SwipeableChallanCard({
  challan,
  resolvedPhone,
  canDelete = true,
  onDelete,
  onPrint,
  onWhatsApp,
}: SwipeableChallanCardProps) {
  const router = useRouter();

  const handleCardClick = () => {
    router.push(`/challans/${challan.id}`);
  };

  const creator = challan.created_by || challan.prepared_by || '';

  return (
    <div className="relative overflow-hidden rounded-xl select-none group">
      {/* Challan Card (Swipe-to-delete disabled on mobile to prevent accidental deletes) */}
      <div
        onClick={handleCardClick}
        className="relative z-10 card p-3 shadow-xs active:scale-[0.99] border border-surface-200/90 bg-white transition-shadow cursor-pointer"
      >

        {/* Header row: Number, Date, Status */}
        <div className="flex items-center justify-between gap-2 mb-1.5">
          <div className="flex items-center gap-1.5 flex-wrap">
            <span className="font-mono font-bold text-primary-600 text-sm">
              {challan.challan_number}
            </span>
            {challan.pi_number && (
              <span className="font-mono font-semibold text-[10px] text-blue-700 bg-blue-50 px-1.5 py-0.2 rounded border border-blue-200" title="Proforma Invoice ID">
                PI: {challan.pi_number}
              </span>
            )}
            {challan.reference_number && (
              <span className="font-mono font-semibold text-[10px] text-amber-700 bg-amber-50 px-1.5 py-0.2 rounded border border-amber-200" title="Staff Purchase / Work Order">
                PO: {challan.reference_number}
              </span>
            )}
            <span className="text-[11px] text-surface-400">
              • {formatDateIndian(challan.challan_date)}
            </span>
            {creator && (
              <span className="text-[10px] font-semibold px-1.5 py-0.2 rounded-full bg-surface-100 text-surface-600 border border-surface-200">
                👤 {creator}
              </span>
            )}
          </div>

          <span
            className={cn(
              'px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider border',
              challan.status === 'final'
                ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                : challan.status === 'draft'
                ? 'bg-amber-50 text-amber-700 border-amber-200'
                : 'bg-red-50 text-red-700 border-red-200'
            )}
          >
            {challan.status}
          </span>
        </div>

        {/* Customer name & Item snippet */}
        <div className="py-1.5 border-y border-surface-100">
          <div className="font-bold text-xs text-surface-900 truncate">
            {challan.customer_name}
          </div>
          <div className="text-[11px] text-surface-500 truncate mt-0.5">
            {challan.items && challan.items[0]?.item_description ? (
              <span>
                {challan.items[0].item_description}
                {challan.items[0].rate && ` @ ₹${challan.items[0].rate}`}
                {challan.items.length > 1 && ` (+${challan.items.length - 1} more)`}
              </span>
            ) : (
              'No items specified'
            )}
          </div>
        </div>

        {/* Footer row: Quantity, Amount & Fast Action Buttons */}
        <div className="flex items-center justify-between pt-2">
          <div className="flex items-center gap-1.5 flex-wrap">
            <span className="text-xs font-bold text-surface-800">
              {challan.total_quantity}{' '}
              <span className="font-normal text-[11px] text-surface-400">
                {challan.items?.[0]?.unit || 'sheets'}
              </span>
            </span>
            {challan.total_amount && challan.total_amount > 0 ? (
              <span className="font-mono text-primary-700 bg-primary-50 border border-primary-200 px-1.5 py-0.5 rounded text-[11px] font-bold flex items-center gap-1">
                {challan.apply_gst && (
                  <span className="text-[9px] uppercase font-bold text-emerald-700 bg-emerald-100/70 px-1 rounded">
                    GST
                  </span>
                )}
                {challan.apply_additional_9 && (
                  <span className="text-[9px] uppercase font-bold text-amber-800 bg-amber-100/70 px-1 rounded">
                    +9%
                  </span>
                )}
                ₹{challan.total_amount.toLocaleString('en-IN')}
              </span>
            ) : null}
          </div>

          <div
            className="flex items-center gap-1"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Print / PDF */}
            <button
              onClick={(e) => onPrint(challan, e)}
              className="p-1.5 bg-surface-100 text-surface-700 rounded-lg hover:bg-surface-200 active:scale-95 transition-all"
              title="Print Official Proforma / Challan"
            >
              <Printer size={14} />
            </button>

            {/* WhatsApp */}
            {(() => {
              const phone = (resolvedPhone || challan.customer_phone || '').trim();
              return (
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    onWhatsApp(challan, e);
                  }}
                  className={cn(
                    'p-1.5 rounded-lg active:scale-95 transition-all',
                    phone
                      ? 'bg-emerald-50 text-emerald-700 hover:bg-emerald-100'
                      : 'bg-amber-50 text-amber-700 hover:bg-amber-100'
                  )}
                  title={
                    phone
                      ? `Share WhatsApp (${phone})`
                      : 'Enter Customer Phone & Share WhatsApp'
                  }
                >
                  <Send size={14} />
                </button>
              );
            })()}

            {/* Edit */}
            <button
              onClick={(e) => {
                e.stopPropagation();
                router.push(`/challans/${challan.id}/edit`);
              }}
              className="p-1.5 bg-surface-100 text-surface-700 rounded-lg hover:bg-surface-200 active:scale-95 transition-all"
              title="Edit Challan"
            >
              <Edit size={14} />
            </button>

            {/* Visible Direct Trash / Delete Button (Admin only) */}
            {canDelete && (
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  onDelete(challan);
                }}
                className="p-1.5 bg-rose-50 text-rose-600 hover:bg-rose-100 rounded-lg active:scale-90 transition-all border border-rose-200/60"
                title="Delete Challan"
              >
                <Trash2 size={14} />
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
