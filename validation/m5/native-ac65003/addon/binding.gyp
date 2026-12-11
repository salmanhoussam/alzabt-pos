{
  "targets": [
    {
      "target_name": "alzabt_fs_addon",
      "sources": ["src/alzabt_fs_addon.cc"],
      "defines": ["NAPI_VERSION=8", "UNICODE", "_UNICODE", "WIN32_LEAN_AND_MEAN"],
      "msvs_settings": {
        "VCCLCompilerTool": { "AdditionalOptions": ["/Brepro", "/utf-8"] },
        "VCLinkerTool": { "AdditionalOptions": ["/Brepro"] }
      }
    },
    {
      "target_name": "alzabt_fs_native",
      "sources": ["src/alzabt_fs_native.cc"],
      "defines": ["NAPI_VERSION=8", "UNICODE", "_UNICODE", "WIN32_LEAN_AND_MEAN"],
      "libraries": ["bcrypt.lib", "advapi32.lib", "authz.lib"],
      "msvs_settings": {
        "VCCLCompilerTool": { "AdditionalOptions": ["/Brepro", "/utf-8", "/W3", "/EHsc"] },
        "VCLinkerTool": { "AdditionalOptions": ["/Brepro"] }
      }
    },
    {
      "target_name": "alzabt_fs_native_fi",
      "sources": ["src/alzabt_fs_native.cc"],
      "defines": ["NAPI_VERSION=8", "UNICODE", "_UNICODE", "WIN32_LEAN_AND_MEAN", "ALZABT_FAULT_INJECTION"],
      "libraries": ["bcrypt.lib", "advapi32.lib", "authz.lib"],
      "msvs_settings": {
        "VCCLCompilerTool": { "AdditionalOptions": ["/Brepro", "/utf-8", "/W3", "/EHsc"] },
        "VCLinkerTool": { "AdditionalOptions": ["/Brepro"] }
      }
    }
  ]
}
