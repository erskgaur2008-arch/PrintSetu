import React, { useEffect, useState } from 'react';
import {
  bytesToBase64,
  fetchShopRelayKey,
  submitEncryptedRemoteJob,
  type RelayPublicKeyResponse,
  type RelaySubmitResponse,
} from './remoteRelay';

interface RemoteRelayPanelProps {
  shopId: string;
  relayUrl: string;
}

function formatIst(iso?: string): string {
  if (!iso) return '';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso;
  return `${dt.toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  })} IST`;
}

export const RemoteRelayPanel: React.FC<RemoteRelayPanelProps> = ({ shopId, relayUrl }) => {
  const [keyInfo, setKeyInfo] = useState<RelayPublicKeyResponse | null>(null);
  const [loadingKey, setLoadingKey] = useState(true);
  const [keyError, setKeyError] = useState<string | null>(null);

  const [file, setFile] = useState<File | null>(null);
  const [copies, setCopies] = useState(1);
  const [colorMode, setColorMode] = useState<'bw' | 'color'>('bw');
  const [duplex, setDuplex] = useState<'simplex' | 'duplex'>('simplex');
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<RelaySubmitResponse | null>(null);

  useEffect(() => {
    let active = true;
    setLoadingKey(true);
    setKeyError(null);
    fetchShopRelayKey(relayUrl, shopId)
      .then((info) => {
        if (active) setKeyInfo(info);
      })
      .catch((err) => {
        if (active) setKeyError(err instanceof Error ? err.message : 'Relay unavailable for this shop.');
      })
      .finally(() => {
        if (active) setLoadingKey(false);
      });
    return () => {
      active = false;
    };
  }, [relayUrl, shopId]);

  const maxRawBytes = Math.min(keyInfo?.maxCiphertextBytes ?? 637_000, 450_000);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!keyInfo || !file) return;
    setError(null);
    if (file.size > maxRawBytes) {
      setError(
        `Selected file is ${Math.ceil(file.size / 1024)} KB. For 4G/5G encrypted upload, keep files under ${Math.floor(maxRawBytes / 1024)} KB (use File Compressor or shop Wi-Fi for large PDFs).`,
      );
      return;
    }
    setBusy(true);
    try {
      const buf = new Uint8Array(await file.arrayBuffer());
      const res = await submitEncryptedRemoteJob(
        relayUrl,
        shopId,
        keyInfo.publicKeySpkiBase64,
        {
          fileName: file.name,
          contentType: file.type || 'application/octet-stream',
          fileBase64: bytesToBase64(buf),
          copies: Math.max(1, Math.min(50, copies)),
          colorMode,
          duplex,
          notes: notes.trim().slice(0, 200) || undefined,
        },
        keyInfo.maxCiphertextBytes ?? 637_000,
      );
      setReceipt(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not encrypt and send job.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="sheet" aria-label="4G/5G Encrypted Remote Upload">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 8 }}>
        <h2 style={{ margin: 0, fontSize: 17 }}>4G/5G Encrypted Print Send</h2>
        <span className="counter-chip">E2EE • Zero-Knowledge</span>
      </div>
      <p className="muted" style={{ fontSize: 13, marginTop: 0 }}>
        Your file and print options are encrypted right inside your browser (ECDH P-256 + AES-256-GCM) for shop{' '}
        <strong>{shopId}</strong> before leaving your phone. The relay server cannot read your file and deletes the
        ciphertext immediately once the shop PC receives it.
      </p>

      {loadingKey && <p className="muted">Verifying shop encryption key…</p>}
      {!loadingKey && keyError && (
        <div className="alert alert-error" role="alert">
          {keyError}
        </div>
      )}

      {!loadingKey && keyInfo && receipt && (
        <div className="alert alert-success" role="status">
          <strong>Encrypted job sent!</strong>
          <div style={{ marginTop: 6, fontSize: 13 }}>
            Tracking ID: <code>{receipt.envelopeId}</code>
            {receipt.expiresAtIso && (
              <>
                <br />
                Auto-deletes if uncollected by: <strong>{formatIst(receipt.expiresAtIso)}</strong>
              </>
            )}
          </div>
          <button
            type="button"
            className="btn btn-secondary"
            style={{ marginTop: 10 }}
            onClick={() => {
              setReceipt(null);
              setFile(null);
              setNotes('');
            }}
          >
            Send Another File
          </button>
        </div>
      )}

      {!loadingKey && keyInfo && !receipt && (
        <form onSubmit={handleSubmit} style={{ display: 'grid', gap: 12 }}>
          {error && (
            <div className="alert alert-error" role="alert">
              {error}
            </div>
          )}

          <label style={{ display: 'grid', gap: 4, fontSize: 14, fontWeight: 600 }}>
            Select Document or Photo (max {Math.floor(maxRawBytes / 1024)} KB)
            <input
              type="file"
              accept="application/pdf,image/jpeg,image/png,image/webp"
              onChange={(e) => setFile(e.target.files?.[0] ?? null)}
              required
            />
          </label>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(110px, 1fr))', gap: 10 }}>
            <label style={{ display: 'grid', gap: 4, fontSize: 13, fontWeight: 600 }}>
              Copies
              <input
                type="number"
                min={1}
                max={50}
                value={copies}
                onChange={(e) => setCopies(Number(e.target.value) || 1)}
              />
            </label>
            <label style={{ display: 'grid', gap: 4, fontSize: 13, fontWeight: 600 }}>
              Color
              <select value={colorMode} onChange={(e) => setColorMode(e.target.value === 'color' ? 'color' : 'bw')}>
                <option value="bw">Black &amp; White</option>
                <option value="color">Color</option>
              </select>
            </label>
            <label style={{ display: 'grid', gap: 4, fontSize: 13, fontWeight: 600 }}>
              Sides
              <select
                value={duplex}
                onChange={(e) => setDuplex(e.target.value === 'duplex' ? 'duplex' : 'simplex')}
              >
                <option value="simplex">Single-sided</option>
                <option value="duplex">Double-sided</option>
              </select>
            </label>
          </div>

          <label style={{ display: 'grid', gap: 4, fontSize: 13, fontWeight: 600 }}>
            Note for Shop (encrypted, optional)
            <input
              type="text"
              maxLength={200}
              placeholder="e.g. Print page 1 only, glossy paper"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
            />
          </label>

          <button type="submit" className="btn btn-primary" disabled={busy || !file}>
            {busy ? 'Encrypting & Sending…' : 'Encrypt & Send over 4G/5G'}
          </button>
        </form>
      )}
    </section>
  );
};
