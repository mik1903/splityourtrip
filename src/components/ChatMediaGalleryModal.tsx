import PrivateImage, {useMediaUri} from './PrivateImage';
import React, { useState, useRef, useEffect, useCallback, memo } from 'react';
import {
  Modal,
  View,
  Text,
  Image,
  StyleSheet,
  TouchableOpacity,
  TouchableWithoutFeedback,
  FlatList,
  Dimensions,
  ActivityIndicator,
  StatusBar,
  Platform,
  ScrollView,
  Share,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { requireOptionalNativeModule } from 'expo-modules-core';

let Video: any = null;
let ResizeMode: any = { CONTAIN: 'contain', COVER: 'cover', STRETCH: 'stretch' };
if (requireOptionalNativeModule('ExponentAV')) {
  try {
    const ExpoAV = require('expo-av');
    Video = ExpoAV.Video;
    ResizeMode = ExpoAV.ResizeMode || ResizeMode;
  } catch {
    // Graceful fallback if expo-av not available
  }
}

export interface ChatMediaItem {
  id: string;
  url: string;
  type: 'image' | 'video';
  senderName?: string;
  timestamp?: string;
  caption?: string;
  messageId?: string;
  duration?: number;
}

interface ChatMediaGalleryModalProps {
  visible: boolean;
  mediaItems: ChatMediaItem[];
  initialIndex: number;
  onClose: () => void;
}

const { width: SCREEN_WIDTH, height: SCREEN_HEIGHT } = Dimensions.get('window');

function formatMediaDateTime(isoString?: string): string {
  if (!isoString) return '';
  try {
    const d = new Date(isoString);
    const now = new Date();
    const isToday = d.toDateString() === now.toDateString();
    const timeStr = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    if (isToday) {
      return `Today, ${timeStr}`;
    }
    const dateStr = d.toLocaleDateString([], { month: 'short', day: 'numeric' });
    return `${dateStr}, ${timeStr}`;
  } catch {
    return '';
  }
}

// Single Image Slide
const ImageSlide = memo(({
  item,
  onToggleChrome,
}: {
  item: ChatMediaItem;
  onToggleChrome: () => void;
}) => {
  const [loading, setLoading] = useState(true);
  const [hasError, setHasError] = useState(false);

  return (
    <View style={styles.slideContainer}>
      <ScrollView
        style={styles.zoomScrollView}
        contentContainerStyle={styles.zoomScrollContent}
        maximumZoomScale={3}
        minimumZoomScale={1}
        showsHorizontalScrollIndicator={false}
        showsVerticalScrollIndicator={false}
        centerContent
      >
        <TouchableWithoutFeedback onPress={onToggleChrome}>
          <View style={styles.imageWrapper}>
            {loading && !hasError && (
              <View style={styles.loaderContainer}>
                <ActivityIndicator size="large" color="#FFFFFF" />
              </View>
            )}

            {hasError ? (
              <View style={styles.errorContainer}>
                <Ionicons name="image-outline" size={56} color="rgba(255,255,255,0.4)" />
                <Text style={styles.errorTitle}>Image Unavailable</Text>
                <Text style={styles.errorSubtitle}>
                  Unable to load attachment or file is missing.
                </Text>
              </View>
            ) : (
              <PrivateImage
                source={{ uri: item.url }}
                style={styles.fullMedia}
                resizeMode="contain"
                onLoadStart={() => setLoading(true)}
                onLoadEnd={() => setLoading(false)}
                onError={() => {
                  setLoading(false);
                  setHasError(true);
                }}
              />
            )}
          </View>
        </TouchableWithoutFeedback>
      </ScrollView>
    </View>
  );
});

// Single Video Slide
const VideoSlide = memo(({
  item,
  isActive,
  isMuted,
  onToggleChrome,
}: {
  item: ChatMediaItem;
  isActive: boolean;
  isMuted: boolean;
  onToggleChrome: () => void;
}) => {
  const mediaUri=useMediaUri(item.url);
  const videoRef = useRef<any>(null);
  const [isPlaying, setIsPlaying] = useState(isActive);
  const [videoLoading, setVideoLoading] = useState(true);

  useEffect(() => {
    if (!isActive) {
      setIsPlaying(false);
    } else {
      setIsPlaying(true);
    }
  }, [isActive]);

  const togglePlay = () => {
    setIsPlaying(prev => !prev);
  };

  return (
    <View style={styles.slideContainer}>
      <TouchableWithoutFeedback onPress={onToggleChrome}>
        <View style={styles.imageWrapper}>
          {Video && mediaUri ? (
            <Video
              ref={videoRef}
              source={{ uri: mediaUri }}
              style={styles.fullMedia}
              resizeMode={ResizeMode.CONTAIN}
              useNativeControls={false}
              shouldPlay={isActive && isPlaying}
              isLooping
              isMuted={isMuted}
              onLoadStart={() => setVideoLoading(true)}
              onReadyForDisplay={() => setVideoLoading(false)}
            />
          ) : (
            <View style={styles.errorContainer}>
              <Ionicons name="videocam-off-outline" size={56} color="rgba(255,255,255,0.4)" />
              <Text style={styles.errorTitle}>Video Player Unavailable</Text>
            </View>
          )}

          {videoLoading && (
            <View style={styles.loaderContainer}>
              <ActivityIndicator size="large" color="#FFFFFF" />
            </View>
          )}

          {/* Central Play/Pause button */}
          <TouchableOpacity
            activeOpacity={0.8}
            style={[
              styles.videoPlayBtnOverlay,
              isPlaying && { opacity: 0 },
            ]}
            onPress={togglePlay}
          >
            <View style={styles.videoPlayBtnBubble}>
              <Ionicons
                name={isPlaying ? 'pause' : 'play'}
                size={34}
                color="#FFFFFF"
                style={!isPlaying ? { marginLeft: 3 } : undefined}
              />
            </View>
          </TouchableOpacity>
        </View>
      </TouchableWithoutFeedback>
    </View>
  );
});

export default function ChatMediaGalleryModal({
  visible,
  mediaItems,
  initialIndex,
  onClose,
}: ChatMediaGalleryModalProps) {
  const insets = useSafeAreaInsets();
  const [currentIndex, setCurrentIndex] = useState(initialIndex || 0);
  const [chromeVisible, setChromeVisible] = useState(true);
  const [isMuted, setIsMuted] = useState(false);
  const flatListRef = useRef<FlatList>(null);

  // Sync index when opening or when initialIndex changes
  useEffect(() => {
    if (visible && mediaItems.length > 0) {
      const targetIndex = Math.min(Math.max(initialIndex, 0), mediaItems.length - 1);
      setCurrentIndex(targetIndex);
      setTimeout(() => {
        flatListRef.current?.scrollToIndex({ index: targetIndex, animated: false });
      }, 50);
    }
  }, [visible, initialIndex, mediaItems.length]);

  const toggleChrome = useCallback(() => {
    setChromeVisible(prev => !prev);
  }, []);

  const handleShare = async () => {
    const currentItem = mediaItems[currentIndex];
    if (currentItem?.url) {
      try {
        await Share.share({
          url: currentItem.url,
          message: currentItem.caption || currentItem.url,
        });
      } catch (err) {
        // User dismissed share
      }
    }
  };

  const currentMedia = mediaItems[currentIndex] || mediaItems[0];
  const totalCount = mediaItems.length;

  if (!visible || mediaItems.length === 0) return null;

  return (
    <Modal
      visible={visible}
      transparent={false}
      animationType="fade"
      statusBarTranslucent
      onRequestClose={onClose}
    >
      <View style={styles.container}>
        <StatusBar barStyle="light-content" backgroundColor="#000000" />

        {/* Horizontal Swiping Media List */}
        <FlatList
          ref={flatListRef}
          data={mediaItems}
          keyExtractor={item => item.id}
          horizontal
          pagingEnabled
          showsHorizontalScrollIndicator={false}
          initialScrollIndex={Math.min(Math.max(initialIndex, 0), mediaItems.length - 1)}
          getItemLayout={(_, index) => ({
            length: SCREEN_WIDTH,
            offset: SCREEN_WIDTH * index,
            index,
          })}
          onMomentumScrollEnd={e => {
            const newIndex = Math.round(e.nativeEvent.contentOffset.x / SCREEN_WIDTH);
            if (newIndex >= 0 && newIndex < mediaItems.length) {
              setCurrentIndex(newIndex);
            }
          }}
          renderItem={({ item, index }) => {
            const isActive = index === currentIndex;
            if (item.type === 'video') {
              return (
                <VideoSlide
                  item={item}
                  isActive={isActive}
                  isMuted={isMuted}
                  onToggleChrome={toggleChrome}
                />
              );
            }
            return (
              <ImageSlide
                item={item}
                onToggleChrome={toggleChrome}
              />
            );
          }}
        />

        {/* Top Header Bar */}
        {chromeVisible && (
          <View
            style={[
              styles.headerOverlay,
              { paddingTop: Math.max(insets.top, 24) + 8 },
            ]}
          >
            {/* Back / Close button */}
            <TouchableOpacity
              onPress={onClose}
              style={styles.headerIconButton}
              hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
            >
              <Ionicons name="arrow-back" size={26} color="#FFFFFF" />
            </TouchableOpacity>

            {/* Title & Metadata */}
            <View style={styles.headerTitleContainer}>
              <Text style={styles.headerSenderName} numberOfLines={1}>
                {currentMedia?.senderName || 'Photo / Video'}
              </Text>
              <Text style={styles.headerTimestamp} numberOfLines={1}>
                {formatMediaDateTime(currentMedia?.timestamp)}
              </Text>
            </View>

            {/* Media Counter Badge & Action icons */}
            <View style={styles.headerActionsRight}>
              {totalCount > 1 && (
                <View style={styles.counterBadge}>
                  <Text style={styles.counterText}>
                    {currentIndex + 1} / {totalCount}
                  </Text>
                </View>
              )}

              {/* Video Mute Toggle */}
              {currentMedia?.type === 'video' && (
                <TouchableOpacity
                  onPress={() => setIsMuted(prev => !prev)}
                  style={styles.headerActionIcon}
                  hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                >
                  <Ionicons
                    name={isMuted ? 'volume-mute' : 'volume-high'}
                    size={22}
                    color="#FFFFFF"
                  />
                </TouchableOpacity>
              )}

              {/* Share */}
              <TouchableOpacity
                onPress={handleShare}
                style={styles.headerActionIcon}
                hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              >
                <Ionicons name="share-outline" size={22} color="#FFFFFF" />
              </TouchableOpacity>
            </View>
          </View>
        )}

        {/* Bottom Caption Bar */}
        {chromeVisible && currentMedia?.caption ? (
          <View
            style={[
              styles.footerOverlay,
              { paddingBottom: Math.max(insets.bottom, 16) + 12 },
            ]}
          >
            <Text style={styles.captionText}>
              {currentMedia.caption}
            </Text>
          </View>
        ) : null}
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#000000',
  },
  slideContainer: {
    width: SCREEN_WIDTH,
    height: SCREEN_HEIGHT,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#000000',
  },
  zoomScrollView: {
    width: SCREEN_WIDTH,
    height: SCREEN_HEIGHT,
  },
  zoomScrollContent: {
    width: SCREEN_WIDTH,
    height: SCREEN_HEIGHT,
    alignItems: 'center',
    justifyContent: 'center',
  },
  imageWrapper: {
    width: SCREEN_WIDTH,
    height: SCREEN_HEIGHT,
    alignItems: 'center',
    justifyContent: 'center',
  },
  fullMedia: {
    width: SCREEN_WIDTH,
    height: SCREEN_HEIGHT * 0.85,
  },
  loaderContainer: {
    ...StyleSheet.absoluteFillObject,
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 2,
  },
  errorContainer: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 36,
  },
  errorTitle: {
    color: '#FFFFFF',
    fontSize: 16,
    fontWeight: '700',
    marginTop: 12,
  },
  errorSubtitle: {
    color: 'rgba(255, 255, 255, 0.65)',
    fontSize: 13,
    marginTop: 6,
    textAlign: 'center',
  },
  videoPlayBtnOverlay: {
    ...StyleSheet.absoluteFillObject,
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 5,
  },
  videoPlayBtnBubble: {
    width: 64,
    height: 64,
    borderRadius: 32,
    backgroundColor: 'rgba(0, 0, 0, 0.58)',
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1.5,
    borderColor: 'rgba(255, 255, 255, 0.4)',
  },
  headerOverlay: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingBottom: 12,
    backgroundColor: 'rgba(0, 0, 0, 0.65)',
    zIndex: 10,
  },
  headerIconButton: {
    padding: 6,
    marginRight: 10,
  },
  headerTitleContainer: {
    flex: 1,
  },
  headerSenderName: {
    color: '#FFFFFF',
    fontSize: 16,
    fontWeight: '700',
  },
  headerTimestamp: {
    color: 'rgba(255, 255, 255, 0.7)',
    fontSize: 12,
    marginTop: 1,
  },
  headerActionsRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  counterBadge: {
    backgroundColor: 'rgba(255, 255, 255, 0.2)',
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 12,
  },
  counterText: {
    color: '#FFFFFF',
    fontSize: 12,
    fontWeight: '600',
  },
  headerActionIcon: {
    padding: 4,
  },
  footerOverlay: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
    paddingHorizontal: 20,
    paddingTop: 16,
    backgroundColor: 'rgba(0, 0, 0, 0.72)',
    zIndex: 10,
  },
  captionText: {
    color: '#FFFFFF',
    fontSize: 15,
    lineHeight: 21,
    textAlign: 'center',
  },
});
