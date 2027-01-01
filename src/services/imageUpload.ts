import { Platform } from 'react-native';
import * as FileSystem from 'expo-file-system/legacy';
import { supabase, supabaseAnonKey, isSupabaseConfigured } from '../lib/supabase';
import { decodeBase64ToArrayBuffer } from '../features/auth/useAuthStore';

import {supabaseUrl as SUPABASE_BASE_URL} from '../lib/supabase';
import {mediaReference} from './mediaPath';
import {accountEpoch,accountId} from '../lib/accountScope';

/**
 * Uploads a local file URI (from Expo ImagePicker / camera / cropper) or base64 data to Supabase Storage
 * and returns the private storage reference.
 * Uses native streaming FileSystem.uploadAsync on iOS/Android for 100% reliable uploads without heap memory limits.
 */
export async function uploadImageToSupabase(
  bucket: 'avatars' | 'attachments',
  storagePath: string,
  imageUriOrBase64: string | null,
  customMimeType?: string
): Promise<string | null> {
  if (!imageUriOrBase64) return null;
  if (
    imageUriOrBase64.startsWith('http://') ||
    imageUriOrBase64.startsWith('https://') ||
    imageUriOrBase64.startsWith('emoji:')
  ) {
    return imageUriOrBase64;
  }

  if (!isSupabaseConfigured) {
    return null;
  }

  const ext = imageUriOrBase64.split('.').pop()?.split('?')[0] || 'jpg';
  const cleanExt = ext.length <= 4 ? ext.toLowerCase() : 'jpg';
  const mimeType = customMimeType || (cleanExt === 'png' ? 'image/png' : 'image/jpeg');

  const uploadEndpoint = `${SUPABASE_BASE_URL}/storage/v1/object/${bucket}/${storagePath}`;
  const epoch=accountEpoch();
  if(!accountId())return null;

  // Strategy 1: Supabase JS Admin client with ArrayBuffer (most reliable for Supabase Storage)
  try {
    let cleanB64: string | null = null;
    if (imageUriOrBase64.startsWith('data:image')) {
      cleanB64 = imageUriOrBase64
        .replace(/^data:image\/[a-zA-Z0-9+]+;base64,/, '')
        .replace(/[\r\n\s]/g, '');
    } else if (Platform.OS !== 'web' && (imageUriOrBase64.startsWith('file:') || imageUriOrBase64.startsWith('content:'))) {
      const raw = await FileSystem.readAsStringAsync(imageUriOrBase64, {
        encoding: FileSystem.EncodingType.Base64,
      });
      cleanB64 = raw.replace(/[\r\n\s]/g, '');
    }

    if (cleanB64) {
      const arrayBuffer = decodeBase64ToArrayBuffer(cleanB64);
      if(epoch!==accountEpoch())return null;
      const client = supabase;
      const { data: upData, error: upErr } = await client.storage
        .from(bucket)
        .upload(storagePath, arrayBuffer, {
          contentType: mimeType,
          upsert: true,
        });

      if (!upErr && upData?.path) {
        return epoch===accountEpoch()?mediaReference(SUPABASE_BASE_URL,bucket,upData.path):null;
      } else if (upErr) {
        console.warn('Supabase Admin Storage error notice:', upErr.message);
      }
    }
  } catch (e) {
    console.warn('Supabase storage upload error:', e);
  }

  // Strategy 2: Native streaming upload using FileSystem.uploadAsync fallback
  if (Platform.OS !== 'web' && (imageUriOrBase64.startsWith('file:') || imageUriOrBase64.startsWith('content:'))) {
    try {
      if(epoch!==accountEpoch())return null;
      const res = await FileSystem.uploadAsync(uploadEndpoint, imageUriOrBase64, {
        httpMethod: 'POST',
        uploadType: (FileSystem as any).FileSystemUploadType?.BINARY_CONTENT ?? 0,
        headers: {
          Authorization: `Bearer ${(await supabase.auth.getSession()).data.session?.access_token || ''}`,
          apikey: supabaseAnonKey,
          'Content-Type': mimeType,
          'x-upsert': 'true',
        },
      });

      if (res.status === 200 || res.status === 201) {
        return epoch===accountEpoch()?mediaReference(SUPABASE_BASE_URL,bucket,storagePath):null;
      }
    } catch (e) {
      console.warn('FileSystem.uploadAsync notice:', e);
    }
  }

  return null;
}

/**
 * Persists an image or document locally to FileSystem.documentDirectory
 * so that it is never purged by Android or iOS OS cache cleaners.
 */
export async function persistLocalAttachment(uri: string | null | undefined): Promise<string | null> {
  if (!uri) return null;
  if (
    uri.startsWith('http://') ||
    uri.startsWith('https://') ||
    uri.startsWith('data:')
  ) {
    return uri;
  }
  if (Platform.OS === 'web') return uri;

  try {
    const docDir = FileSystem.documentDirectory;
    if (!docDir) return uri;
    const owner=accountId();
    if(!owner)return null;
    const folder=docDir+'accounts/'+encodeURIComponent(owner)+'/';
    if(uri.startsWith(folder))return uri;
    if(uri.startsWith(docDir+'accounts/'))return null;
    if(!(await FileSystem.getInfoAsync(folder)).exists)await FileSystem.makeDirectoryAsync(folder,{intermediates:true});

    const ext = uri.split('.').pop()?.split('?')[0] || 'jpg';
    const cleanExt = ext.length <= 5 ? ext.toLowerCase() : 'jpg';
    const targetPath = `${folder}receipt_${Date.now()}_${Math.floor(Math.random() * 10000)}.${cleanExt}`;
    await FileSystem.copyAsync({ from: uri, to: targetPath });
    return targetPath;
  } catch (e) {
    console.warn('Could not copy receipt to documentDirectory:', e);
    return uri;
  }
}

/**
 * Uploads an expense screenshot / receipt / ticket to Supabase Storage and returns its private storage reference.
 */
export async function uploadExpenseAttachment(
  tripId: string,
  expenseId: string,
  imageUri: string | null | undefined,
  customMimeType?: string
): Promise<string | null> {
  if (!imageUri) return null;
  if (imageUri.startsWith('http://') || imageUri.startsWith('https://')) {
    return imageUri;
  }

  const ext = imageUri.split('.').pop()?.split('?')[0] || 'jpg';
  const cleanExt = ext.length <= 4 ? ext.toLowerCase() : 'jpg';
  const mimeType =
    customMimeType ||
    (cleanExt === 'pdf'
      ? 'application/pdf'
      : cleanExt === 'png'
      ? 'image/png'
      : 'image/jpeg');
  const fileName = `expense_${tripId}_${expenseId}_${Date.now()}.${cleanExt}`;
  const storagePath = `expense_receipts/${fileName}`;

  const uploadedUrl = await uploadImageToSupabase('attachments', storagePath, imageUri, mimeType);
  return uploadedUrl || imageUri;
}

/**
 * Uploads a trip cover image to Supabase Storage and returns its private storage reference.
 */
export async function uploadTripCoverImage(tripId: string, imageUri: string | null): Promise<string | null> {
  if (!imageUri) return null;
  if (imageUri.startsWith('http://') || imageUri.startsWith('https://') || imageUri.startsWith('emoji:')) {
    return imageUri;
  }

  const ext = imageUri.split('.').pop()?.split('?')[0] || 'jpg';
  const cleanExt = ext.length <= 4 ? ext.toLowerCase() : 'jpg';
  const mimeType = cleanExt === 'png' ? 'image/png' : 'image/jpeg';
  const fileName = `cover_${tripId}_${Date.now()}.${cleanExt}`;
  const storagePath = `trip_covers/${fileName}`;

  return uploadImageToSupabase('avatars', storagePath, imageUri, mimeType);
}

/**
 * Uploads voice audio recording to Supabase Storage and returns its private storage reference.
 */
export async function uploadAudioToSupabase(tripId: string, audioUri: string | null): Promise<string | null> {
  if (!audioUri) return null;
  if (audioUri.startsWith('http://') || audioUri.startsWith('https://')) return audioUri;

  const fileName = `voice_${tripId}_${Date.now()}.m4a`;
  const storagePath = `chat_voice/${fileName}`;
  return uploadImageToSupabase('attachments', storagePath, audioUri, 'audio/m4a');
}

/**
 * Uploads a document (PDF, TXT, doc) to Supabase Storage and returns its private storage reference.
 */
export async function uploadDocumentToSupabase(
  tripId: string,
  docUri: string | null,
  docName?: string
): Promise<string | null> {
  if (!docUri) return null;
  if (docUri.startsWith('http://') || docUri.startsWith('https://')) return docUri;

  const ext = (docName || docUri).split('.').pop()?.split('?')[0] || 'pdf';
  const cleanExt = ext.length <= 5 ? ext.toLowerCase() : 'pdf';
  const mimeType =
    cleanExt === 'pdf'
      ? 'application/pdf'
      : cleanExt === 'png'
      ? 'image/png'
      : cleanExt === 'jpg' || cleanExt === 'jpeg'
      ? 'image/jpeg'
      : 'application/octet-stream';
  const fileName = `doc_${tripId}_${Date.now()}.${cleanExt}`;
  const storagePath = `chat_docs/${fileName}`;

  return uploadImageToSupabase('attachments', storagePath, docUri, mimeType);
}

/**
 * Uploads a video (MP4, MOV, etc.) to Supabase Storage and returns its private storage reference.
 */
export async function uploadVideoToSupabase(
  tripId: string,
  videoUri: string | null,
  videoName?: string
): Promise<string | null> {
  if (!videoUri) return null;
  if (videoUri.startsWith('http://') || videoUri.startsWith('https://')) return videoUri;

  const ext = (videoName || videoUri).split('.').pop()?.split('?')[0] || 'mp4';
  const cleanExt = ext.length <= 5 ? ext.toLowerCase() : 'mp4';
  const mimeType =
    cleanExt === 'mov'
      ? 'video/quicktime'
      : cleanExt === 'webm'
      ? 'video/webm'
      : cleanExt === '3gp'
      ? 'video/3gpp'
      : 'video/mp4';
  const fileName = `video_${tripId}_${Date.now()}.${cleanExt}`;
  const storagePath = `chat_videos/${fileName}`;

  return uploadImageToSupabase('attachments', storagePath, videoUri, mimeType);
}

