Pod::Spec.new do |s|
  s.name           = 'ThetaCalls'
  s.version        = '1.0.0'
  s.summary        = 'Calls: CallKit, PushKit and LiveKit'
  s.description    = 'The native half of Theta calls on iOS (OSO-1657)'
  s.author         = 'Theta'
  s.homepage       = 'https://theta.dk'
  s.license        = { :type => 'AGPL-3.0-or-later' }
  s.platforms      = { :ios => '16.4' }
  s.swift_version  = '5.9'
  s.source         = { git: '' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'
  s.dependency 'LiveKitClient', '2.20.1'
  # The version @sentry/react-native's RNSentry pins: one Sentry in the app, started here first.
  s.dependency 'Sentry/HybridSDK', '8.58.0'
  s.frameworks = 'CallKit', 'PushKit', 'AVFoundation', 'AVKit', 'AudioToolbox', 'UIKit'

  s.source_files = "**/*.{h,m,swift}"
  s.resource_bundles = { 'ThetaCallsResources' => ['Resources/**/*'] }
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
  }
end
