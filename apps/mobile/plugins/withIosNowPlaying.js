/* global require, module */
/* eslint-disable @typescript-eslint/no-require-imports */
const fs = require('fs');
const path = require('path');
const { withDangerousMod, withXcodeProject } = require('expo/config-plugins');

const SWIFT_SOURCE = `import Foundation
import MediaPlayer
import AVFoundation
import UIKit

@objc(KanzheMedia)
class KanzheMedia: NSObject {
  @objc static func requiresMainQueueSetup() -> Bool { true }
  @objc var bridge: RCTBridge?

  private var commandsRegistered = false
  private var lastCoverUrl: String?
  private var lastArtwork: MPMediaItemArtwork?
  private var artworkGeneration = 0
  private var nowPlayingInfo: [String: Any] = [:]

  private func emitCommand(_ cmd: String) {
    DispatchQueue.main.async {
      self.bridge?.eventDispatcher()?.sendDeviceEvent(withName: "kanzheRemoteCommand", body: cmd)
    }
  }

  private func ensureRegistered() {
    if commandsRegistered { return }
    commandsRegistered = true

    DispatchQueue.main.async {
      UIApplication.shared.beginReceivingRemoteControlEvents()
      let center = MPRemoteCommandCenter.shared()
      center.playCommand.isEnabled = true
      center.playCommand.addTarget { [weak self] _ in
        self?.emitCommand("play")
        return .success
      }
      center.pauseCommand.isEnabled = true
      center.pauseCommand.addTarget { [weak self] _ in
        self?.emitCommand("pause")
        return .success
      }
      center.togglePlayPauseCommand.isEnabled = true
      center.togglePlayPauseCommand.addTarget { [weak self] _ in
        self?.emitCommand("toggle")
        return .success
      }
      center.nextTrackCommand.isEnabled = true
      center.nextTrackCommand.addTarget { [weak self] _ in
        self?.emitCommand("next")
        return .success
      }
      center.previousTrackCommand.isEnabled = true
      center.previousTrackCommand.addTarget { [weak self] _ in
        self?.emitCommand("prev")
        return .success
      }
      center.changePlaybackPositionCommand.isEnabled = true
      center.changePlaybackPositionCommand.addTarget { [weak self] event in
        guard let posEvent = event as? MPChangePlaybackPositionCommandEvent else { return .commandFailed }
        let ms = Int(posEvent.positionTime * 1000.0)
        self?.emitCommand("seek:\\(ms)")
        return .success
      }
    }
  }

  @objc(updateNowPlaying:artist:coverUrl:isPlaying:)
  func updateNowPlaying(_ title: String, artist: String, coverUrl: String?, isPlaying: Bool) {
    // Serialize every mutation of nowPlayingInfo/lastArtwork on the main
    // queue. A late image download from the previous track must never replace
    // the current track's artwork or write the dictionary from a URLSession queue.
    DispatchQueue.main.async { [weak self] in
      guard let self = self else { return }
      self.ensureRegistered()
      self.artworkGeneration += 1
      let generation = self.artworkGeneration
      self.nowPlayingInfo[MPMediaItemPropertyTitle] = title
      self.nowPlayingInfo[MPMediaItemPropertyArtist] = artist
      self.nowPlayingInfo[MPNowPlayingInfoPropertyPlaybackRate] = isPlaying ? 1.0 : 0.0

      if coverUrl == self.lastCoverUrl {
        if let art = self.lastArtwork {
          self.nowPlayingInfo[MPMediaItemPropertyArtwork] = art
        } else {
          self.nowPlayingInfo.removeValue(forKey: MPMediaItemPropertyArtwork)
        }
      } else {
        // Clear stale artwork immediately when the new row has no remote cover
        // (local file, absent image) while an old request may still be in flight.
        self.lastCoverUrl = coverUrl
        self.lastArtwork = nil
        self.nowPlayingInfo.removeValue(forKey: MPMediaItemPropertyArtwork)
        if let urlStr = coverUrl, let url = URL(string: urlStr),
           let scheme = url.scheme?.lowercased(), scheme == "http" || scheme == "https" {
          URLSession.shared.dataTask(with: url) { [weak self] data, _, _ in
            guard let data = data, let img = UIImage(data: data) else { return }
            DispatchQueue.main.async {
              guard let self = self, self.artworkGeneration == generation,
                    self.lastCoverUrl == urlStr else { return }
              let artwork = MPMediaItemArtwork(boundsSize: img.size) { _ in img }
              self.lastArtwork = artwork
              self.nowPlayingInfo[MPMediaItemPropertyArtwork] = artwork
              MPNowPlayingInfoCenter.default().nowPlayingInfo = self.nowPlayingInfo
            }
          }.resume()
        }
      }
      MPNowPlayingInfoCenter.default().nowPlayingInfo = self.nowPlayingInfo
    }
  }

  @objc(updateProgress:durationMs:)
  func updateProgress(_ positionMs: Double, durationMs: Double) {
    DispatchQueue.main.async { [weak self] in
      guard let self = self else { return }
      self.nowPlayingInfo[MPNowPlayingInfoPropertyElapsedPlaybackTime] = max(0.0, positionMs / 1000.0)
      if durationMs > 0 {
        self.nowPlayingInfo[MPMediaItemPropertyPlaybackDuration] = durationMs / 1000.0
      }
      MPNowPlayingInfoCenter.default().nowPlayingInfo = self.nowPlayingInfo
    }
  }

  @objc func clearNotification() {
    DispatchQueue.main.async { [weak self] in
      guard let self = self else { return }
      self.artworkGeneration += 1
      self.lastCoverUrl = nil
      self.lastArtwork = nil
      self.nowPlayingInfo.removeAll()
      MPNowPlayingInfoCenter.default().nowPlayingInfo = nil
    }
  }
}
`;

const BRIDGE_SOURCE = `#import <React/RCTBridgeModule.h>

@interface RCT_EXTERN_MODULE(KanzheMedia, NSObject)
RCT_EXTERN_METHOD(updateNowPlaying:(NSString *)title artist:(NSString *)artist coverUrl:(NSString *)coverUrl isPlaying:(BOOL)isPlaying)
RCT_EXTERN_METHOD(updateProgress:(double)positionMs durationMs:(double)durationMs)
RCT_EXTERN_METHOD(clearNotification)
@end
`;

module.exports = function withIosNowPlaying(config) {
  config = withDangerousMod(config, [
    'ios',
    async (cfg) => {
      const appName = cfg.modRequest.projectName || 'KanzheRadio';
      const iosDir = path.join(cfg.modRequest.platformProjectRoot, appName);
      fs.mkdirSync(iosDir, { recursive: true });
      fs.writeFileSync(path.join(iosDir, 'KanzheMedia.swift'), SWIFT_SOURCE, 'utf8');
      fs.writeFileSync(path.join(iosDir, 'KanzheMediaBridge.m'), BRIDGE_SOURCE, 'utf8');
      return cfg;
    },
  ]);

  config = withXcodeProject(config, (cfg) => {
    const proj = cfg.modResults;
    const appName = cfg.modRequest.projectName || 'KanzheRadio';
    const groupKey = proj.findPBXGroupKey({ name: appName }) || proj.getFirstProject().firstProject.mainGroup;
    proj.addSourceFile(`${appName}/KanzheMedia.swift`, null, groupKey);
    proj.addSourceFile(`${appName}/KanzheMediaBridge.m`, null, groupKey);
    return cfg;
  });

  return config;
};
