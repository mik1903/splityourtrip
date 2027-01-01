import React, { useState, useRef, useEffect, useMemo } from 'react';
import {
  View,
  Text,
  StyleSheet,
  Modal,
  TouchableOpacity,
  ActivityIndicator,
  Alert,
  StatusBar,
  InteractionManager,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { CameraView, useCameraPermissions } from 'expo-camera';
import * as ImagePicker from 'expo-image-picker';
import { useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { extractPaymentFromScreenshot } from '../services/receiptOcr';
import { requestCloudProcessingConsent } from '../lib/cloudProcessingConsent';
import { AmountChoices, scannedAmount } from '../services/receiptAmountReview';
import { useTheme } from '../theme/useThemeStore';
import { useResponsive } from '../theme/responsive';

export interface ScannedBillResult {
  amount: string;
  amountChoicesPaise?: AmountChoices;
  description: string;
  category: string;
  paymentMode: 'upi' | 'cash' | 'other';
  upiTxnId: string;
  detectedApp: string;
  receiverName?: string;
  imageUri: string;
}

interface BillScannerModalProps {
  visible: boolean;
  onClose: () => void;
  /**
   * If provided (e.g. inside an existing trip or friend expense screen),
   * the scanned result is returned directly to this callback.
   * If NOT provided (global modal flow), it automatically navigates to /shared-payment
   * where the user can pick between trips and friends!
   */
  onScanComplete?: (result: ScannedBillResult) => void;
}

export default function BillScannerModal({
  visible,
  onClose,
  onScanComplete,
}: BillScannerModalProps) {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { colors, isDark } = useTheme();
  const { width, height, isSmall, isTablet, scaleFont, moderateScale } = useResponsive();

  const [permission, requestPermission] = useCameraPermissions();
  const cameraRef = useRef<CameraView>(null);
  const pickerInFlightRef = useRef(false);
  const pendingNavTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [isTorchOn, setIsTorchOn] = useState(false);
  const [facing, setFacing] = useState<'back' | 'front'>('back');
  const [isProcessing, setIsProcessing] = useState(false);
  const [isPickerOpen, setIsPickerOpen] = useState(false);
  const [processingStatus, setProcessingStatus] = useState('Reading receipt...');
  const [qrProcessed, setQrProcessed] = useState(false);

  const frameWidth = Math.round(
    Math.min(width * (isSmall ? 0.84 : 0.80), isTablet ? 400 : 330)
  );
  const frameHeight = Math.round(
    Math.min(height * (isSmall ? 0.42 : 0.46), frameWidth * 1.24)
  );
  const shutterSize = isSmall ? 70 : 78;
  const shutterInnerSize = isSmall ? 54 : 62;
  const sideBtnSize = isSmall ? 44 : 48;

  const uiPalette = useMemo(
    () => ({
      cameraBg: '#0E1116',
      chromeGlass: 'rgba(30, 34, 40, 0.82)',
      chromeGlassStrong: 'rgba(20, 23, 28, 0.90)',
      chromeBorder: 'rgba(232, 236, 242, 0.22)',
      silver: colors.silver || '#E8ECF2',
      silverMuted: 'rgba(232, 236, 242, 0.30)',
      accentRed: colors.textOnSilver || '#B5504F',
      primaryBtnBg: isDark ? colors.silver || '#E8ECF2' : colors.primary || '#2B2F36',
      primaryBtnText: isDark ? colors.textOnSilver || '#B5504F' : '#FFFFFF',
    }),
    [colors, isDark]
  );

  useEffect(() => {
    if (visible) {
      setQrProcessed(false);
      if (pendingNavTimerRef.current) {
        clearTimeout(pendingNavTimerRef.current);
        pendingNavTimerRef.current = null;
      }
      // Only request camera permission once if it can still be prompted
      if (permission && !permission.granted && permission.canAskAgain) {
        requestPermission().catch(() => {});
      }
    } else {
      setIsTorchOn(false);
      setIsProcessing(false);
      setIsPickerOpen(false);
      pickerInFlightRef.current = false;
    }
  }, [visible, permission?.granted, permission?.canAskAgain]);

  const closeAndNavigateToSharedPayment = (params: Record<string, string>) => {
    onClose();
    if (pendingNavTimerRef.current) {
      clearTimeout(pendingNavTimerRef.current);
    }
    // Wait for Android/iOS Modal dismissal animation so router.push is never dropped;
    // intentionally not cleared on modal unmount so navigation still completes cleanly.
    InteractionManager.runAfterInteractions(() => {
      pendingNavTimerRef.current = setTimeout(() => {
        pendingNavTimerRef.current = null;
        router.push({
          pathname: '/shared-payment',
          params,
        });
      }, 220);
    });
  };

  // Process the captured or selected image URI through OCR
  const processImageUri = async (uri: string) => {
    try {
      setIsProcessing(true);
      setProcessingStatus('Reading receipt & payment details...');

      const allowCloud = await requestCloudProcessingConsent('receipt');
      const { parsed } = await extractPaymentFromScreenshot(uri, null, { allowCloud });

      const { amount, amountChoicesPaise } = scannedAmount(parsed);

      let desc = '';
      if (parsed.receiverName) {
        desc = `Paid to ${parsed.receiverName}`;
      } else if (parsed.billNumber) {
        desc = `Bill #${parsed.billNumber}`;
      } else if (parsed.app !== 'unknown') {
        desc = `Payment via ${parsed.app.toUpperCase()}`;
      } else {
        desc = 'Scanned Expense';
      }

      const result: ScannedBillResult = {
        amount,
        amountChoicesPaise,
        description: desc,
        category: parsed.suggestedCategory || 'Food',
        paymentMode: parsed.app !== 'unknown' || parsed.receiverVpa || parsed.upiTxnId ? 'upi' : 'cash',
        upiTxnId: parsed.upiTxnId || '',
        detectedApp: parsed.app || 'unknown',
        receiverName: parsed.receiverName,
        imageUri: uri,
      };

      if (onScanComplete) {
        // Direct mode: return to caller screen (e.g. Add Expense screen)
        onScanComplete(result);
        onClose();
      } else {
        // Global mode: close scanner and open /shared-payment after Modal teardown completes
        closeAndNavigateToSharedPayment({
          imageUri: uri,
          amount: result.amount,
          ...(amountChoicesPaise ? { amountChoices: amountChoicesPaise.join(',') } : {}),
          description: result.description,
          category: result.category,
          receiverName: parsed.receiverName || '',
          detectedApp: result.detectedApp,
          upiTxnId: result.upiTxnId,
          ocrAttempted: '1',
        });
      }
    } catch (e: any) {
      console.log('Error scanning image:', e);
      Alert.alert(
        'Scan Notice',
        'Image selected, but text was not clearly detected. You can still enter details on the next screen.',
        [
          {
            text: 'Continue',
            onPress: () => {
              const fallbackResult: ScannedBillResult = {
                amount: '',
                description: 'Scanned Bill',
                category: 'Food',
                paymentMode: 'cash',
                upiTxnId: '',
                detectedApp: 'unknown',
                imageUri: uri,
              };
              if (onScanComplete) {
                onScanComplete(fallbackResult);
                onClose();
              } else {
                closeAndNavigateToSharedPayment({
                  imageUri: uri,
                  ocrAttempted: '1',
                });
              }
            },
          },
          { text: 'Try Again', style: 'cancel' },
        ]
      );
    } finally {
      setIsProcessing(false);
    }
  };

  // Manual shutter click: Capture photo with live camera
  const handleCapturePhoto = async () => {
    if (isProcessing || pickerInFlightRef.current) return;
    try {
      setIsProcessing(true);
      setProcessingStatus('Capturing bill photo...');

      if (cameraRef.current) {
        const photo = await cameraRef.current.takePictureAsync({
          quality: 0.85,
          skipProcessing: false,
        });
        if (photo?.uri) {
          await processImageUri(photo.uri);
          return;
        }
      }

      // Fallback if cameraRef didn't produce photo
      const result = await ImagePicker.launchCameraAsync({
        mediaTypes: ImagePicker.MediaTypeOptions.Images,
        allowsEditing: false,
        quality: 0.85,
      });

      if (!result.canceled && result.assets && result.assets.length > 0 && result.assets[0]?.uri) {
        await processImageUri(result.assets[0].uri);
      }
    } catch (e: any) {
      console.log('Camera capture error:', e);
      Alert.alert(
        'Camera Notice',
        'Could not capture from camera directly. You can pick the bill photo from your gallery.',
        [
          { text: 'Open Gallery', onPress: () => void handleSelectFromGallery() },
          { text: 'Cancel', style: 'cancel' },
        ]
      );
    } finally {
      setIsProcessing(false);
    }
  };

  // Pick payment screenshot or bill from device gallery using system Photo Picker (zero permission prompt needed)
  const handleSelectFromGallery = async () => {
    if (isProcessing || pickerInFlightRef.current) return;
    pickerInFlightRef.current = true;
    setIsPickerOpen(true);
    try {
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ImagePicker.MediaTypeOptions.Images,
        allowsEditing: false,
        quality: 0.85,
        allowsMultipleSelection: false,
      });

      const pickedUri =
        !result.canceled && result.assets && result.assets.length > 0 ? result.assets[0]?.uri : null;

      if (pickedUri) {
        setIsProcessing(true);
        setProcessingStatus('Scanning selected photo...');
        await processImageUri(pickedUri);
      }
    } catch (e: any) {
      Alert.alert('Gallery Error', e?.message || 'Could not select photo.');
    } finally {
      pickerInFlightRef.current = false;
      setIsPickerOpen(false);
    }
  };

  // Hardware Barcode / UPI QR Code Detection (does not capture image files)
  const handleBarcodeScanned = async (scanningResult: { data: string }) => {
    if (qrProcessed || isProcessing || isPickerOpen) return;
    const data = scanningResult.data;
    if (data && (data.startsWith('upi://pay') || data.startsWith('upi://'))) {
      setQrProcessed(true);
      try {
        setIsProcessing(true);
        setProcessingStatus('Detected UPI QR Code...');

        const queryPart = data.includes('?') ? data.split('?')[1] : '';
        const searchParams = new URLSearchParams(queryPart);
        const pa = searchParams.get('pa') || '';
        const pn = decodeURIComponent(searchParams.get('pn') || '');
        const am = searchParams.get('am') || '';

        const result: ScannedBillResult = {
          amount: am,
          description: pn ? `Paid to ${pn}` : 'UPI QR Payment',
          category: 'General',
          paymentMode: 'upi',
          upiTxnId: pa,
          detectedApp: 'UPI QR',
          receiverName: pn || undefined,
          imageUri: '',
        };

        if (onScanComplete) {
          onScanComplete(result);
          onClose();
        } else {
          closeAndNavigateToSharedPayment({
            amount: am,
            description: result.description,
            category: result.category,
            receiverName: pn,
            upiTxnId: pa,
            detectedApp: 'UPI QR',
            ocrAttempted: '1',
          });
        }
      } catch (err) {
        console.log('Error parsing UPI QR:', err);
        setQrProcessed(false);
      } finally {
        setIsProcessing(false);
      }
    }
  };

  const hasPermission = Boolean(permission?.granted);
  const canRenderCamera = visible && hasPermission && !isPickerOpen;

  return (
    <Modal
      visible={visible}
      animationType="slide"
      presentationStyle="fullScreen"
      statusBarTranslucent
      onRequestClose={onClose}
    >
      <View style={[styles.container, { backgroundColor: hasPermission ? uiPalette.cameraBg : colors.background }]}>
        {visible && (
          <StatusBar
            barStyle={hasPermission || isDark ? 'light-content' : 'dark-content'}
            backgroundColor={hasPermission ? uiPalette.cameraBg : colors.background}
          />
        )}

        {/* 1. Live Camera View (pauses cleanly while gallery sheet opens or modal is hidden) */}
        {canRenderCamera ? (
          <CameraView
            ref={cameraRef}
            style={StyleSheet.absoluteFillObject}
            facing={facing}
            enableTorch={isTorchOn}
            barcodeScannerSettings={{
              barcodeTypes: ['qr'],
            }}
            onBarcodeScanned={isProcessing ? undefined : handleBarcodeScanned}
          />
        ) : hasPermission ? (
          <View style={[StyleSheet.absoluteFillObject, { backgroundColor: uiPalette.cameraBg }]} />
        ) : (
          <View
            style={[
              StyleSheet.absoluteFillObject,
              styles.noPermissionContainer,
              { backgroundColor: colors.background },
            ]}
          >
            <View
              style={[
                styles.noPermissionCard,
                {
                  backgroundColor: colors.card,
                  borderColor: colors.border,
                  maxWidth: isTablet ? 420 : 350,
                },
              ]}
            >
              <View
                style={[
                  styles.noPermissionIconCircle,
                  {
                    backgroundColor: colors.silverBg,
                    borderColor: colors.border,
                  },
                ]}
              >
                <Ionicons name="camera-outline" size={34} color={colors.textOnSilver} />
              </View>
              <Text
                style={[
                  styles.noPermissionTitle,
                  { color: colors.text, fontSize: scaleFont(18) },
                ]}
              >
                Camera Access Required
              </Text>
              <Text
                style={[
                  styles.noPermissionText,
                  { color: colors.textSecondary, fontSize: scaleFont(13) },
                ]}
              >
                Allow camera access to capture bills and scan UPI QR codes, or pick a payment screenshot directly from your gallery.
              </Text>
              <TouchableOpacity
                style={[
                  styles.permissionActionBtn,
                  { backgroundColor: uiPalette.primaryBtnBg },
                ]}
                onPress={() => requestPermission()}
                activeOpacity={0.82}
              >
                <Text
                  style={[
                    styles.permissionActionBtnText,
                    { color: uiPalette.primaryBtnText, fontSize: scaleFont(14) },
                  ]}
                >
                  Allow Camera Access
                </Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[
                  styles.permissionGalleryBtn,
                  {
                    backgroundColor: colors.cardSecondary,
                    borderColor: colors.border,
                  },
                ]}
                onPress={handleSelectFromGallery}
                activeOpacity={0.8}
              >
                <Ionicons name="images-outline" size={18} color={colors.text} />
                <Text
                  style={[
                    styles.permissionGalleryBtnText,
                    { color: colors.text, fontSize: scaleFont(13) },
                  ]}
                >
                  Choose from Gallery
                </Text>
              </TouchableOpacity>
            </View>
          </View>
        )}

        {/* 2. Top Bar (Close, Title Badge, Torch) */}
        <View
          style={[
            styles.topBarWrapper,
            { paddingTop: Math.max(insets.top, 14) + 8 },
          ]}
        >
          <View style={[styles.topBar, { maxWidth: 640 }]}>
            <TouchableOpacity
              style={[
                styles.topIconBtn,
                {
                  backgroundColor: uiPalette.chromeGlass,
                  borderColor: uiPalette.chromeBorder,
                },
              ]}
              onPress={onClose}
              hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
              activeOpacity={0.78}
            >
              <Ionicons name="close" size={22} color={uiPalette.silver} />
            </TouchableOpacity>

            <View
              style={[
                styles.topBadge,
                {
                  backgroundColor: uiPalette.chromeGlass,
                  borderColor: uiPalette.chromeBorder,
                },
              ]}
            >
              <Ionicons name="receipt-outline" size={14} color={uiPalette.accentRed} />
              <Text
                style={[styles.topBadgeText, { color: uiPalette.silver, fontSize: scaleFont(11) }]}
                numberOfLines={1}
              >
                BILL & QR SCANNER
              </Text>
            </View>

            <TouchableOpacity
              style={[
                styles.topIconBtn,
                {
                  backgroundColor: isTorchOn ? uiPalette.silver : uiPalette.chromeGlass,
                  borderColor: isTorchOn ? uiPalette.silver : uiPalette.chromeBorder,
                },
              ]}
              onPress={() => setIsTorchOn(prev => !prev)}
              disabled={!hasPermission}
              hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
              activeOpacity={0.78}
            >
              <Ionicons
                name={isTorchOn ? 'flash' : 'flash-outline'}
                size={20}
                color={isTorchOn ? uiPalette.accentRed : uiPalette.silver}
              />
            </TouchableOpacity>
          </View>
        </View>

        {/* 3. Center Scanner Viewfinder (only when camera active) */}
        {hasPermission && (
          <View style={styles.viewfinderContainer} pointerEvents="none">
            <View
              style={[
                styles.scanReticle,
                {
                  width: frameWidth,
                  height: frameHeight,
                  borderColor: uiPalette.silverMuted,
                },
              ]}
            >
              <View style={[styles.cornerBracket, styles.bracketTopLeft, { borderColor: uiPalette.silver }]} />
              <View style={[styles.cornerBracket, styles.bracketTopRight, { borderColor: uiPalette.silver }]} />
              <View style={[styles.cornerBracket, styles.bracketBottomLeft, { borderColor: uiPalette.silver }]} />
              <View style={[styles.cornerBracket, styles.bracketBottomRight, { borderColor: uiPalette.silver }]} />
            </View>

            {/* User Guide Pill */}
            <View
              style={[
                styles.guidePill,
                {
                  maxWidth: frameWidth + 24,
                  backgroundColor: uiPalette.chromeGlass,
                  borderColor: uiPalette.chromeBorder,
                },
              ]}
            >
              <Ionicons name="camera-outline" size={14} color={uiPalette.silver} />
              <Text
                style={[styles.guidePillText, { color: uiPalette.silver, fontSize: scaleFont(12) }]}
              >
                Align bill or UPI QR in frame, then tap Capture
              </Text>
            </View>
          </View>
        )}

        {/* 4. Bottom Controls (Gallery, Manual Capture Shutter, Flip) */}
        <View
          style={[
            styles.bottomBarContainer,
            {
              backgroundColor: uiPalette.chromeGlassStrong,
              borderTopColor: uiPalette.chromeBorder,
              paddingBottom: Math.max(insets.bottom, 16) + 12,
              paddingTop: moderateScale(14),
            },
          ]}
        >
          <View style={[styles.bottomBar, { maxWidth: 520 }]}>
            {/* Gallery Picker Button */}
            <TouchableOpacity
              style={styles.sideControlBtn}
              onPress={handleSelectFromGallery}
              activeOpacity={0.75}
              disabled={isProcessing}
            >
              <View
                style={[
                  styles.sideIconCircle,
                  {
                    width: sideBtnSize,
                    height: sideBtnSize,
                    borderRadius: sideBtnSize / 2,
                    backgroundColor: 'rgba(232, 236, 242, 0.12)',
                    borderColor: uiPalette.chromeBorder,
                  },
                ]}
              >
                <Ionicons name="images-outline" size={21} color={uiPalette.silver} />
              </View>
              <Text
                style={[styles.sideControlText, { color: uiPalette.silver, fontSize: scaleFont(11) }]}
                numberOfLines={1}
              >
                Gallery
              </Text>
            </TouchableOpacity>

            {/* Manual Shutter Button (Signature Moonlight Silver + Dull Red CTA) */}
            <TouchableOpacity
              style={styles.shutterColumn}
              onPress={handleCapturePhoto}
              activeOpacity={0.78}
              disabled={isProcessing || !hasPermission}
            >
              <View
                style={[
                  styles.shutterOuter,
                  {
                    width: shutterSize,
                    height: shutterSize,
                    borderRadius: shutterSize / 2,
                    borderColor: uiPalette.silver,
                    opacity: hasPermission ? 1 : 0.45,
                  },
                ]}
              >
                <View
                  style={[
                    styles.shutterInner,
                    {
                      width: shutterInnerSize,
                      height: shutterInnerSize,
                      borderRadius: shutterInnerSize / 2,
                      backgroundColor: uiPalette.silver,
                    },
                  ]}
                >
                  <Ionicons name="camera" size={isSmall ? 24 : 28} color={uiPalette.accentRed} />
                </View>
              </View>
              <Text
                style={[
                  styles.shutterLabel,
                  { color: uiPalette.silver, fontSize: scaleFont(11) },
                ]}
                numberOfLines={1}
              >
                Capture
              </Text>
            </TouchableOpacity>

            {/* Flip Camera Button */}
            <TouchableOpacity
              style={styles.sideControlBtn}
              onPress={() => setFacing(prev => (prev === 'back' ? 'front' : 'back'))}
              activeOpacity={0.75}
              disabled={!hasPermission || isProcessing}
            >
              <View
                style={[
                  styles.sideIconCircle,
                  {
                    width: sideBtnSize,
                    height: sideBtnSize,
                    borderRadius: sideBtnSize / 2,
                    backgroundColor: 'rgba(232, 236, 242, 0.12)',
                    borderColor: uiPalette.chromeBorder,
                    opacity: hasPermission ? 1 : 0.45,
                  },
                ]}
              >
                <Ionicons name="camera-reverse-outline" size={22} color={uiPalette.silver} />
              </View>
              <Text
                style={[styles.sideControlText, { color: uiPalette.silver, fontSize: scaleFont(11) }]}
                numberOfLines={1}
              >
                Flip
              </Text>
            </TouchableOpacity>
          </View>
        </View>

        {/* 5. Fullscreen OCR Processing Overlay */}
        {isProcessing && (
          <View style={styles.processingOverlay}>
            <View
              style={[
                styles.processingCard,
                {
                  backgroundColor: colors.card,
                  borderColor: colors.border,
                  maxWidth: isTablet ? 360 : 310,
                },
              ]}
            >
              <View
                style={[
                  styles.processingSpinnerWrap,
                  { backgroundColor: colors.silverBg, borderColor: colors.border },
                ]}
              >
                <ActivityIndicator size="large" color={colors.textOnSilver} />
              </View>
              <Text
                style={[
                  styles.processingTitle,
                  { color: colors.text, fontSize: scaleFont(16) },
                ]}
              >
                {processingStatus}
              </Text>
              <Text
                style={[
                  styles.processingSubtitle,
                  { color: colors.textSecondary, fontSize: scaleFont(12) },
                ]}
              >
                Extracting amount, merchant & category...
              </Text>
            </View>
          </View>
        )}
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  topBarWrapper: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    zIndex: 20,
    paddingHorizontal: 18,
    alignItems: 'center',
  },
  topBar: {
    width: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  topIconBtn: {
    width: 42,
    height: 42,
    borderRadius: 21,
    justifyContent: 'center',
    alignItems: 'center',
    borderWidth: 1,
  },
  topBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 999,
    borderWidth: 1,
  },
  topBadgeText: {
    fontWeight: '700',
    letterSpacing: 0.9,
  },
  viewfinderContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    zIndex: 10,
    paddingBottom: 42,
  },
  scanReticle: {
    borderRadius: 22,
    borderWidth: 1,
    position: 'relative',
    backgroundColor: 'transparent',
  },
  cornerBracket: {
    position: 'absolute',
    width: 28,
    height: 28,
  },
  bracketTopLeft: {
    top: -1,
    left: -1,
    borderTopWidth: 3.5,
    borderLeftWidth: 3.5,
    borderTopLeftRadius: 20,
  },
  bracketTopRight: {
    top: -1,
    right: -1,
    borderTopWidth: 3.5,
    borderRightWidth: 3.5,
    borderTopRightRadius: 20,
  },
  bracketBottomLeft: {
    bottom: -1,
    left: -1,
    borderBottomWidth: 3.5,
    borderLeftWidth: 3.5,
    borderBottomLeftRadius: 20,
  },
  bracketBottomRight: {
    bottom: -1,
    right: -1,
    borderBottomWidth: 3.5,
    borderRightWidth: 3.5,
    borderBottomRightRadius: 20,
  },
  guidePill: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    marginTop: 18,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 999,
    borderWidth: 1,
  },
  guidePillText: {
    fontWeight: '600',
    flexShrink: 1,
    textAlign: 'center',
  },
  bottomBarContainer: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
    zIndex: 20,
    borderTopWidth: 1,
    paddingHorizontal: 20,
    alignItems: 'center',
  },
  bottomBar: {
    width: '100%',
    flexDirection: 'row',
    alignItems: 'flex-end',
    justifyContent: 'space-around',
  },
  sideControlBtn: {
    alignItems: 'center',
    justifyContent: 'center',
    minWidth: 70,
    paddingBottom: 2,
  },
  sideIconCircle: {
    justifyContent: 'center',
    alignItems: 'center',
    marginBottom: 6,
    borderWidth: 1,
  },
  sideControlText: {
    fontWeight: '600',
  },
  shutterColumn: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  shutterOuter: {
    borderWidth: 3,
    justifyContent: 'center',
    alignItems: 'center',
    marginBottom: 6,
  },
  shutterInner: {
    justifyContent: 'center',
    alignItems: 'center',
  },
  shutterLabel: {
    fontWeight: '700',
    letterSpacing: 0.3,
  },
  noPermissionContainer: {
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 24,
  },
  noPermissionCard: {
    width: '100%',
    padding: 24,
    borderRadius: 22,
    alignItems: 'center',
    borderWidth: 1,
  },
  noPermissionIconCircle: {
    width: 64,
    height: 64,
    borderRadius: 32,
    borderWidth: 1,
    justifyContent: 'center',
    alignItems: 'center',
    marginBottom: 16,
  },
  noPermissionTitle: {
    fontWeight: '700',
    textAlign: 'center',
    marginBottom: 8,
  },
  noPermissionText: {
    lineHeight: 19,
    textAlign: 'center',
    marginBottom: 20,
  },
  permissionActionBtn: {
    width: '100%',
    paddingVertical: 14,
    borderRadius: 14,
    alignItems: 'center',
    marginBottom: 10,
  },
  permissionActionBtnText: {
    fontWeight: '700',
  },
  permissionGalleryBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    width: '100%',
    paddingVertical: 12,
    borderRadius: 14,
    borderWidth: 1,
  },
  permissionGalleryBtnText: {
    fontWeight: '600',
  },
  processingOverlay: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'rgba(14, 17, 22, 0.78)',
    justifyContent: 'center',
    alignItems: 'center',
    zIndex: 99,
    paddingHorizontal: 24,
  },
  processingCard: {
    width: '100%',
    padding: 26,
    borderRadius: 22,
    alignItems: 'center',
    borderWidth: 1,
  },
  processingSpinnerWrap: {
    width: 62,
    height: 62,
    borderRadius: 31,
    borderWidth: 1,
    justifyContent: 'center',
    alignItems: 'center',
  },
  processingTitle: {
    fontWeight: '700',
    marginTop: 16,
    textAlign: 'center',
  },
  processingSubtitle: {
    marginTop: 6,
    textAlign: 'center',
    lineHeight: 18,
  },
});
