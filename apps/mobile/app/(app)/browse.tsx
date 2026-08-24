/**
 * Browse (§9): list and grid, pull-to-refresh, breadcrumb chips, multi-select
 * via long-press, and the full context menu in a bottom sheet.
 *
 * The upload action is a floating button rather than a toolbar item. Sending
 * something from the phone is the single most common reason to open this
 * screen, and on a 6" display the bottom-right corner is the only place a
 * thumb reaches without regripping.
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  FlatList,
  Modal,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  View,
} from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { Image } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import * as DocumentPicker from 'expo-document-picker';
import * as ImagePicker from 'expo-image-picker';
import type { Entry, ListResult } from '@landrop/shared';
import { formatBytes, formatSelection, formatWhen } from '@landrop/shared';
import {
  Body,
  Button,
  Chip,
  Empty,
  Eyebrow,
  FileGlyph,
  GlassPane,
  Heading,
  IconButton,
  Ionicons,
  Mono,
  Screen,
  SheetAction,
  SheetHandle,
  useTheme,
} from '../../src/components/ui.tsx';
import { api, thumbUrl } from '../../src/api/client.ts';
import { uploadFile } from '../../src/api/uploads.ts';
import { useServers } from '../../src/store/servers.ts';
import { useTransfers } from '../../src/store/transfers.ts';
import { usePins } from '../../src/store/pins.ts';
import { elevation, radius, space, text as textSize, touch, weight } from '../../src/theme.ts';
import { tabBarInset } from './_layout.tsx';

export default function Browse() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{ root?: string; path?: string }>();

  const connection = useServers((state) => state.connection());
  const activeServer = useServers((state) => state.active());

  // Offline pins are per server, so the store is opened against the active one
  // and reconciled once the connection is up (§9).
  const openPins = usePins((state) => state.open);
  const reconcilePins = usePins((state) => state.reconcile);
  const pin = usePins((state) => state.pin);
  const unpin = usePins((state) => state.unpin);
  // The list itself, not the store's `isPinned` helper: a method's identity
  // never changes, so selecting it would leave the sheet showing a stale label.
  const pins = usePins((state) => state.pins);
  const pinning = usePins((state) => state.working);

  const [roots, setRoots] = useState<Array<{ id: string; label: string; writable: boolean }>>([]);
  const [root, setRoot] = useState(params.root ?? '');
  const [path, setPath] = useState(params.path ?? '');
  const [listing, setListing] = useState<ListResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [sheetFor, setSheetFor] = useState<Entry | null>(null);
  const [uploadSheet, setUploadSheet] = useState(false);
  const [grid, setGrid] = useState(false);

  const selecting = selected.size > 0;
  const isPinned = (candidate: string) => pins.some((held) => held.key === `${root}:${candidate}`);

  // No server: back to Discover rather than an empty screen.
  useEffect(() => {
    if (!connection) router.replace('/');
  }, [connection]);

  useEffect(() => {
    if (!connection) return;
    void api
      .roots(connection)
      .then((found) => {
        setRoots(found);
        if (!root && found[0]) setRoot(found[0].id);
      })
      .catch((cause: Error) => setError(cause.message));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connection?.baseUrl]);

  // §9: pins re-verify by mtime on reconnect. Reaching the browser is the
  // moment a server is known to be up, so that is where the pass runs.
  useEffect(() => {
    if (!connection || !activeServer) return;
    void openPins(activeServer.key).then(() => reconcilePins(connection));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connection?.baseUrl, activeServer?.key]);

  const load = useCallback(async () => {
    if (!connection || !root) return;
    setLoading(true);
    try {
      setListing(await api.list(connection, { root, path }));
      setError(null);
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connection?.baseUrl, connection?.token, root, path]);

  useEffect(() => {
    void load();
  }, [load]);

  const entries = useMemo(() => listing?.entries ?? [], [listing]);
  const selectedEntries = useMemo(
    () => entries.filter((entry) => selected.has(entry.path)),
    [entries, selected],
  );

  const open = (entry: Entry) => {
    if (selecting) {
      toggle(entry);
      return;
    }
    if (entry.isDir) {
      setPath(entry.path);
      setSelected(new Set());
      return;
    }
    router.push({
      pathname: '/preview',
      params: { root, path: entry.path, name: entry.name, kind: entry.kind },
    });
  };

  const toggle = (entry: Entry) => {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(entry.path)) next.delete(entry.path);
      else next.add(entry.path);
      return next;
    });
  };

  /** §9: uploads go to the configured inbox, chunked and resumable. */
  const startUpload = async (files: Array<{ uri: string; name: string; size: number }>) => {
    if (!connection) return;
    const target = { root, path };

    for (const file of files) {
      const id = `upload:${file.uri}:${Date.now()}`;
      useTransfers.getState().add({
        id,
        source: 'upload',
        kind: 'upload',
        state: 'running',
        from: file.name,
        to: `${target.root}/${target.path || ''}`,
        movedBytes: 0,
        totalBytes: file.size,
        error: null,
        startedAt: Date.now(),
        finishedAt: null,
      });

      const handle = await uploadFile(
        connection,
        { uri: file.uri, name: file.name, size: file.size },
        target,
        {
          onProgress: (sent, total) =>
            useTransfers.getState().update(id, { movedBytes: sent, totalBytes: total }),
          onDone: () => {
            useTransfers.getState().update(id, { state: 'done', finishedAt: Date.now() });
            void load();
          },
          onError: (cause) =>
            useTransfers
              .getState()
              .update(id, { state: 'failed', error: cause.message, finishedAt: Date.now() }),
        },
      );
      useTransfers.getState().update(id, { handle });
    }
    router.push('/transfers');
  };

  const pickDocuments = async () => {
    setUploadSheet(false);
    const result = await DocumentPicker.getDocumentAsync({
      multiple: true,
      copyToCacheDirectory: true,
    });
    if (result.canceled) return;
    await startUpload(
      result.assets.map((asset) => ({
        uri: asset.uri,
        name: asset.name,
        size: asset.size ?? 0,
      })),
    );
  };

  const pickPhotos = async () => {
    setUploadSheet(false);
    const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!permission.granted) return;
    const result = await ImagePicker.launchImageLibraryAsync({
      allowsMultipleSelection: true,
      mediaTypes: ['images', 'videos'],
    });
    if (result.canceled) return;
    await startUpload(
      result.assets.map((asset) => ({
        uri: asset.uri,
        name: asset.fileName ?? `photo-${Date.now()}.jpg`,
        size: asset.fileSize ?? 0,
      })),
    );
  };

  const crumbs = listing?.breadcrumbs ?? [];
  const listPad = tabBarInset(insets.bottom) + touch + space.s4;

  return (
    <Screen>
      {/* Header — the tab group hides the stack header, so this screen owns it. */}
      <View style={{ paddingTop: insets.top + space.s3, paddingHorizontal: space.s4, gap: space.s3 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.s3 }}>
          <View style={{ flex: 1 }}>
            <Eyebrow>Connected to</Eyebrow>
            <Heading numberOfLines={1}>{activeServer?.name ?? 'Files'}</Heading>
          </View>
          <IconButton
            icon={grid ? 'list-outline' : 'grid-outline'}
            label={grid ? 'Show as a list' : 'Show as a grid'}
            onPress={() => setGrid((value) => !value)}
            size={44}
          />
        </View>

        {/* Roots */}
        {roots.length > 0 && (
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={{ gap: space.s2, paddingRight: space.s4 }}
          >
            {roots.map((candidate) => (
              <Chip
                key={candidate.id}
                label={candidate.label}
                icon="hardware-chip-outline"
                active={candidate.id === root}
                onPress={() => {
                  setRoot(candidate.id);
                  setPath('');
                  setSelected(new Set());
                }}
              />
            ))}
          </ScrollView>
        )}

        {/* Breadcrumbs */}
        {crumbs.length > 0 && (
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={{ alignItems: 'center', paddingRight: space.s4 }}
          >
            {crumbs.map((crumb, index) => {
              const last = index === crumbs.length - 1;
              return (
                <View key={crumb.path} style={{ flexDirection: 'row', alignItems: 'center' }}>
                  {index > 0 && (
                    <Ionicons
                      name="chevron-forward"
                      size={13}
                      color={theme.inkFaint}
                      style={{ marginHorizontal: 2 }}
                    />
                  )}
                  <Pressable
                    onPress={() => setPath(crumb.path)}
                    hitSlop={8}
                    accessibilityRole="button"
                    accessibilityLabel={`Go to ${crumb.name}`}
                    style={{ paddingVertical: space.s1, paddingHorizontal: space.s1 }}
                  >
                    <Mono
                      muted={!last}
                      size={textSize.caption}
                      style={last ? { fontWeight: weight.bold } : undefined}
                    >
                      {crumb.name}
                    </Mono>
                  </Pressable>
                </View>
              );
            })}
          </ScrollView>
        )}
      </View>

      {error ? (
        <Empty icon="cloud-offline-outline" title={error}>
          <Button label="Try again" icon="refresh" variant="primary" onPress={() => void load()} />
        </Empty>
      ) : entries.length === 0 && !loading ? (
        <Empty
          icon="folder-open-outline"
          title="Nothing here yet."
          detail="Send something from this phone, or drop files into this folder on your computer."
        >
          <Button
            label="Send files from this phone"
            icon="arrow-up-circle"
            variant="primary"
            onPress={() => setUploadSheet(true)}
          />
        </Empty>
      ) : (
        <FlatList
          key={grid ? 'grid' : 'list'}
          data={entries}
          numColumns={grid ? 3 : 1}
          keyExtractor={(entry) => entry.path}
          contentContainerStyle={{
            paddingHorizontal: space.s4,
            paddingTop: space.s3,
            paddingBottom: listPad,
            gap: grid ? 0 : space.s2,
          }}
          columnWrapperStyle={grid ? { gap: space.s2, marginBottom: space.s2 } : undefined}
          refreshControl={
            <RefreshControl
              refreshing={loading}
              onRefresh={() => void load()}
              tintColor={theme.inkMuted}
            />
          }
          renderItem={({ item }) => {
            const picked = selected.has(item.path);

            return (
              <Pressable
                onPress={() => open(item)}
                onLongPress={() => (selecting ? toggle(item) : setSheetFor(item))}
                delayLongPress={350}
                accessibilityRole="button"
                accessibilityLabel={item.name}
                accessibilityState={{ selected: picked }}
                style={({ pressed }) => [
                  {
                    flex: grid ? 1 : undefined,
                    opacity: pressed ? 0.8 : 1,
                    borderRadius: radius.md,
                    backgroundColor: picked ? theme.accentWash : theme.glass,
                    borderWidth: StyleSheet.hairlineWidth,
                    borderColor: picked ? theme.accent : theme.border,
                    overflow: 'hidden',
                  },
                ]}
              >
                {grid ? (
                  <View>
                    <View
                      style={{
                        aspectRatio: 1,
                        backgroundColor: theme.dark
                          ? 'rgba(255,255,255,0.04)'
                          : 'rgba(15,23,42,0.04)',
                        alignItems: 'center',
                        justifyContent: 'center',
                      }}
                    >
                      {item.hasThumb && connection ? (
                        <Image
                          source={{ uri: thumbUrl(connection, root, item.path, 256) }}
                          style={{ width: '100%', height: '100%' }}
                          contentFit="cover"
                          transition={120}
                        />
                      ) : (
                        <FileGlyph kind={item.kind} isDir={item.isDir} size={38} />
                      )}
                      {picked ? (
                        <View
                          style={{
                            position: 'absolute',
                            top: space.s2,
                            right: space.s2,
                          }}
                        >
                          <Ionicons name="checkmark-circle" size={22} color={theme.accent} />
                        </View>
                      ) : null}
                    </View>
                    <View style={{ padding: space.s2, gap: 1 }}>
                      <Body numberOfLines={1} style={{ fontSize: textSize.caption }}>
                        {item.name}
                      </Body>
                      <Mono muted size={textSize.micro}>
                        {item.isDir ? 'Folder' : formatBytes(item.size)}
                      </Mono>
                    </View>
                  </View>
                ) : (
                  <View
                    style={{
                      flexDirection: 'row',
                      alignItems: 'center',
                      gap: space.s3,
                      padding: space.s3,
                      minHeight: 64,
                    }}
                  >
                    {item.hasThumb && connection ? (
                      <Image
                        source={{ uri: thumbUrl(connection, root, item.path, 128) }}
                        style={{ width: 44, height: 44, borderRadius: radius.xs * 1.4 }}
                        contentFit="cover"
                        transition={120}
                      />
                    ) : (
                      <FileGlyph kind={item.kind} isDir={item.isDir} />
                    )}

                    <View style={{ flex: 1, gap: 2 }}>
                      <Body numberOfLines={1} style={{ fontWeight: weight.medium }}>
                        {item.name}
                      </Body>
                      <Mono muted size={textSize.micro}>
                        {item.isDir ? 'Folder' : formatBytes(item.size)} · {formatWhen(item.mtime)}
                        {isPinned(item.path) ? ' · offline' : ''}
                      </Mono>
                    </View>

                    {picked ? (
                      <Ionicons name="checkmark-circle" size={22} color={theme.accent} />
                    ) : item.isDir ? (
                      <Ionicons name="chevron-forward" size={18} color={theme.inkFaint} />
                    ) : (
                      <Pressable
                        onPress={() => setSheetFor(item)}
                        hitSlop={10}
                        accessibilityRole="button"
                        accessibilityLabel={`More actions for ${item.name}`}
                      >
                        <Ionicons name="ellipsis-horizontal" size={18} color={theme.inkFaint} />
                      </Pressable>
                    )}
                  </View>
                )}
              </Pressable>
            );
          }}
        />
      )}

      {/* Selection bar, or the upload button — never both. */}
      {selecting ? (
        <View
          style={{
            position: 'absolute',
            left: space.s4,
            right: space.s4,
            bottom: tabBarInset(insets.bottom) - space.s2,
          }}
        >
          <GlassPane blur radius={radius.lg} level="strong" depth={3}>
            <View
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                gap: space.s2,
                padding: space.s3,
              }}
            >
              <Mono style={{ flex: 1, paddingLeft: space.s2 }} size={textSize.caption}>
                {formatSelection(
                  selected.size,
                  selectedEntries.reduce((sum, entry) => sum + entry.size, 0),
                )}
              </Mono>
              <Button label="Clear" compact onPress={() => setSelected(new Set())} />
              <Button
                label="Delete"
                icon="trash-outline"
                variant="danger"
                compact
                onPress={() => {
                  if (!connection) return;
                  void api
                    .remove(connection, {
                      src: [...selected].map((p) => ({ root, path: p })),
                      permanent: false,
                    })
                    .then(() => {
                      setSelected(new Set());
                      return load();
                    });
                }}
              />
            </View>
          </GlassPane>
        </View>
      ) : (
        <Pressable
          onPress={() => setUploadSheet(true)}
          accessibilityRole="button"
          accessibilityLabel="Send files from this phone"
          style={({ pressed }) => [
            {
              position: 'absolute',
              right: space.s4,
              bottom: tabBarInset(insets.bottom),
              width: 60,
              height: 60,
              borderRadius: radius.full,
              overflow: 'hidden',
              transform: [{ scale: pressed ? 0.94 : 1 }],
            },
            elevation(3, theme.accent),
          ]}
        >
          <LinearGradient
            colors={theme.accentGradient}
            start={{ x: 0, y: 0 }}
            end={{ x: 1, y: 1 }}
            style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}
          >
            <Ionicons name="arrow-up" size={26} color={theme.accentInk} />
          </LinearGradient>
        </Pressable>
      )}

      {/* Where an upload comes from. */}
      <BottomSheet visible={uploadSheet} onClose={() => setUploadSheet(false)} title="Send from this phone">
        <SheetAction icon="images-outline" label="Photos and videos" onPress={() => void pickPhotos()} />
        <SheetAction icon="document-outline" label="Files" onPress={() => void pickDocuments()} />
      </BottomSheet>

      {/* §9: the full context menu. */}
      <BottomSheet
        visible={sheetFor !== null}
        onClose={() => setSheetFor(null)}
        title={sheetFor?.name ?? ''}
      >
        <SheetAction
          icon="checkmark-circle-outline"
          label="Select"
          onPress={() => {
            if (sheetFor) toggle(sheetFor);
            setSheetFor(null);
          }}
        />
        {!sheetFor?.isDir && (
          <SheetAction
            icon="eye-outline"
            label="Preview"
            onPress={() => {
              const entry = sheetFor;
              setSheetFor(null);
              if (entry) {
                router.push({
                  pathname: '/preview',
                  params: { root, path: entry.path, name: entry.name, kind: entry.kind },
                });
              }
            }}
          />
        )}
        {!sheetFor?.isDir && (
          // §9: keep a copy on the phone. Pinned files re-verify by mtime when
          // the server comes back, so the label states which it is.
          <SheetAction
            icon={sheetFor && isPinned(sheetFor.path) ? 'cloud-offline' : 'cloud-download-outline'}
            label={
              sheetFor && isPinned(sheetFor.path) ? 'Remove the offline copy' : 'Keep offline'
            }
            busy={sheetFor ? pinning.some((job) => job.key === `${root}:${sheetFor.path}`) : false}
            onPress={() => {
              const entry = sheetFor;
              setSheetFor(null);
              if (!connection || !entry) return;
              if (isPinned(entry.path)) void unpin(`${root}:${entry.path}`);
              else void pin(connection, { root, path: entry.path, name: entry.name });
            }}
          />
        )}
        <SheetAction
          icon="copy-outline"
          label="Duplicate"
          onPress={() => {
            const entry = sheetFor;
            setSheetFor(null);
            if (connection && entry) {
              void api.duplicate(connection, { src: [{ root, path: entry.path }] }).then(() => load());
            }
          }}
        />
        <SheetAction
          icon="trash-outline"
          label="Move to trash"
          tone="danger"
          onPress={() => {
            const entry = sheetFor;
            setSheetFor(null);
            if (connection && entry) {
              void api
                .remove(connection, { src: [{ root, path: entry.path }], permanent: false })
                .then(() => load());
            }
          }}
        />
      </BottomSheet>
    </Screen>
  );
}

/**
 * A glass bottom sheet. Tapping the scrim closes it, which is the gesture
 * everyone tries first.
 */
function BottomSheet({
  visible,
  onClose,
  title,
  children,
}: {
  visible: boolean;
  onClose(): void;
  title: string;
  children: React.ReactNode;
}) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <Pressable
        style={{ flex: 1, backgroundColor: theme.scrim }}
        onPress={onClose}
        accessibilityRole="button"
        accessibilityLabel="Close"
      >
        <View style={{ flex: 1 }} />
        {/* Stop taps inside the sheet from reaching the scrim behind it. */}
        <Pressable onPress={() => {}} style={{ paddingHorizontal: space.s2 }}>
          <GlassPane
            blur
            level="strong"
            radius={radius.xl}
            depth={3}
            style={{ marginBottom: insets.bottom + space.s2 }}
          >
            <View style={{ paddingBottom: space.s4, paddingHorizontal: space.s2 }}>
              <SheetHandle />
              <View style={{ paddingHorizontal: space.s3, paddingBottom: space.s2 }}>
                <Eyebrow>{title}</Eyebrow>
              </View>
              {children}
            </View>
          </GlassPane>
        </Pressable>
      </Pressable>
    </Modal>
  );
}
