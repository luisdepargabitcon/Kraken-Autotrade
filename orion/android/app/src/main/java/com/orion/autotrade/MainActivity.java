package com.orion.autotrade;

import com.getcapacitor.BridgeActivity;
import android.os.Bundle;

public class MainActivity extends BridgeActivity {
    @Override public void onCreate(Bundle savedInstanceState) {
        registerPlugin(OrionSecurityPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
