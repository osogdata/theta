Pod::Spec.new do |s|
  s.name           = 'ThetaCredentials'
  s.version        = '1.0.0'
  s.summary        = 'Passkeys for the Theta app'
  s.description    = 'Creates and uses passkeys for the site through AuthenticationServices (OSO-2226)'
  s.author         = 'Theta'
  s.homepage       = 'https://theta.dk'
  s.license        = { :type => 'AGPL-3.0-or-later' }
  s.platforms      = { :ios => '16.4' }
  s.swift_version  = '5.9'
  s.source         = { git: '' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'
  s.frameworks = 'AuthenticationServices', 'LocalAuthentication', 'UIKit'

  s.source_files = "**/*.{h,m,swift}"
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
  }
end
